import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Request, Response, Router } from 'express';
import multer from 'multer';
import { getBackupDir, resolveSqliteDbPath, type DbClient } from '../db/client.ts';
import { recordAuditLog, requireSuperAdmin } from '../middleware/auth.ts';
import { CONFIGURABLE_SETTINGS_SECTIONS } from '../services/brandingService.ts';

const restoreUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

// Pure-Node CRC32 & deflated ZIP archive builder for portable campaign backups
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += 30 + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function rowsToCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows || rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

async function buildCompleteSnapshotPayload(db: DbClient, actorUsername: string) {
  return {
    metadata: {
      app: 'OHB-PCMS',
      schemaVersion: 2,
      dialect: db.dialect,
      createdAt: new Date().toISOString(),
      createdBy: actorUsername,
      note: 'Complete OHB-PCMS backup including administrative reports, vaccination data, teams, vaccines, surveillance, security areas, geography, campaigns, roles, user accounts, branding, and system configurations.',
    },
    regions: await db.query(`SELECT * FROM regions ORDER BY id`),
    zones: await db.query(`SELECT * FROM zones ORDER BY id`),
    woredas: await db.query(`SELECT * FROM woredas ORDER BY id`),
    settlements: await db.query(`SELECT * FROM settlements ORDER BY id`),
    roles: await db.query(`SELECT * FROM roles ORDER BY id`),
    permissions: await db.query(`SELECT * FROM permissions ORDER BY id`),
    role_permissions: await db.query(`SELECT * FROM role_permissions`),
    users: await db.query(
      `SELECT id, username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password, last_login_at, created_at, updated_at FROM users ORDER BY id`
    ),
    user_geographical_assignments: await db.query(`SELECT * FROM user_geographical_assignments ORDER BY id`),
    campaign_years: await db.query(`SELECT * FROM campaign_years ORDER BY id`),
    campaigns: await db.query(`SELECT * FROM campaigns ORDER BY id`),
    campaign_rounds: await db.query(`SELECT * FROM campaign_rounds ORDER BY id`),
    campaign_days: await db.query(`SELECT * FROM campaign_days ORDER BY id`),
    campaign_targets: await db.query(`SELECT * FROM campaign_targets ORDER BY id`),
    import_batches: await db.query(`SELECT * FROM import_batches ORDER BY id`),
    excel_sync_jobs: await db.query(`SELECT * FROM excel_sync_jobs ORDER BY id`),
    excel_sync_changes: await db.query(`SELECT * FROM excel_sync_changes ORDER BY id`),
    daily_reports: await db.query(`SELECT * FROM daily_reports ORDER BY id`),
    vaccination_records: await db.query(`SELECT * FROM vaccination_records ORDER BY id`),
    report_submissions: await db.query(`SELECT * FROM report_submissions ORDER BY id`),
    report_approvals: await db.query(`SELECT * FROM report_approvals ORDER BY id`),
    report_correction_requests: await db.query(`SELECT * FROM report_correction_requests ORDER BY id`),
    vaccine_inventory: await db.query(`SELECT * FROM vaccine_inventory ORDER BY id`),
    vaccine_transactions: await db.query(`SELECT * FROM vaccine_transactions ORDER BY id`),
    surveillance_alerts: await db.query(`SELECT * FROM surveillance_alerts ORDER BY id`),
    security_affected_areas: await db.query(`SELECT * FROM security_affected_areas ORDER BY id`),
    zero_dose_records: await db.query(`SELECT * FROM zero_dose_records ORDER BY id`),
    under_vaccinated_records: await db.query(`SELECT * FROM under_vaccinated_records ORDER BY id`),
    vaccination_teams: await db.query(`SELECT * FROM vaccination_teams ORDER BY id`),
    social_mobilization_records: await db.query(`SELECT * FROM social_mobilization_records ORDER BY id`),
    operational_alerts: await db.query(`SELECT * FROM operational_alerts ORDER BY id`),
    system_settings: await db.query(`SELECT * FROM system_settings ORDER BY key`),
    branding_settings: await db.query(`SELECT * FROM branding_settings ORDER BY id`),
    branding_assets: await db.query(`SELECT * FROM branding_assets ORDER BY id`),
    branding_history: await db.query(`SELECT * FROM branding_history ORDER BY id`),
    role_settings_visibility: await db.query(`SELECT * FROM role_settings_visibility ORDER BY id`),
    smtp_configurations: await db.query(`SELECT * FROM smtp_configurations ORDER BY id`),
    email_notification_settings: await db.query(`SELECT * FROM email_notification_settings ORDER BY event_key`),
    email_templates: await db.query(`SELECT * FROM email_templates ORDER BY event_key`),
    notifications: await db.query(`SELECT * FROM notifications ORDER BY id`),
    audit_logs: await db.query(`SELECT * FROM audit_logs ORDER BY id`),
  };
}

export async function createSnapshotFile(db: DbClient, actorId: number, actorUsername: string, backupType: string, notes: string) {
  const backupDir = getBackupDir();
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `ohb_pcms_full_backup_${stamp}.json`;
  const filePath = path.join(backupDir, fileName);

  const snapshot = await buildCompleteSnapshotPayload(db, actorUsername);
  const payloadText = JSON.stringify(snapshot, null, 2);
  fs.writeFileSync(filePath, payloadText, 'utf8');
  const checksum = crypto.createHash('sha256').update(payloadText).digest('hex');
  const sizeBytes = Buffer.byteLength(payloadText, 'utf8');

  const id = await db.insertReturningId(
    `INSERT INTO backup_records (backup_type, file_name, checksum_sha256, size_bytes, status, triggered_by, notes)
     VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6)`,
    [backupType, fileName, checksum, sizeBytes, actorId, notes]
  );

  return { id, fileName, filePath, checksum, sizeBytes, snapshot };
}

const RESTORE_DELETE_ORDER = [
  'report_approvals',
  'report_correction_requests',
  'report_submissions',
  'vaccination_records',
  'vaccine_inventory',
  'vaccine_transactions',
  'surveillance_alerts',
  'zero_dose_records',
  'under_vaccinated_records',
  'vaccination_teams',
  'social_mobilization_records',
  'operational_alerts',
  'security_affected_areas',
  'daily_reports',
  'excel_sync_changes',
  'excel_sync_jobs',
  'import_batches',
  'campaign_targets',
  'campaign_days',
  'campaign_rounds',
  'campaigns',
  'campaign_years',
  'settlements',
  'woredas',
  'zones',
  'regions',
  'role_settings_visibility',
  'branding_history',
  'branding_assets',
  'branding_settings',
  'smtp_configurations',
  'email_templates',
  'email_notification_settings',
  'notifications',
  'system_settings',
];

const RESTORE_INSERT_ORDER = [
  'system_settings',
  'email_notification_settings',
  'email_templates',
  'smtp_configurations',
  'branding_settings',
  'branding_assets',
  'role_settings_visibility',
  'regions',
  'zones',
  'woredas',
  'settlements',
  'campaign_years',
  'campaigns',
  'campaign_rounds',
  'campaign_days',
  'campaign_targets',
  'import_batches',
  'excel_sync_jobs',
  'excel_sync_changes',
  'daily_reports',
  'security_affected_areas',
  'operational_alerts',
  'social_mobilization_records',
  'vaccination_teams',
  'under_vaccinated_records',
  'zero_dose_records',
  'surveillance_alerts',
  'vaccine_transactions',
  'vaccine_inventory',
  'vaccination_records',
  'report_submissions',
  'report_correction_requests',
  'report_approvals',
];

async function insertRowsIntoTable(tx: DbClient, tableName: string, rows: Array<Record<string, unknown>>) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let inserted = 0;
  for (const row of rows) {
    const keys = Object.keys(row).filter((k) => /^[a-zA-Z0-9_]+$/.test(k));
    if (keys.length === 0) continue;
    const colsSql = keys.join(', ');
    const placeholders = keys.map((_, idx) => `$${idx + 1}`).join(', ');
    const values = keys.map((k) => (row[k] === undefined ? null : row[k]));
    await tx.execute(`INSERT INTO ${tableName} (${colsSql}) VALUES (${placeholders})`, values);
    inserted++;
  }
  return inserted;
}

async function applySnapshotRestore(
  db: DbClient,
  snapshot: Record<string, unknown>,
  actorId: number,
  actorUsername: string
): Promise<{ tablesRestored: number; rowsRestored: number; preRestoreBackupFile: string }> {
  const meta = snapshot.metadata as { app?: string } | undefined;
  if (!meta || meta.app !== 'OHB-PCMS') {
    throw new Error('Invalid backup archive: missing OHB-PCMS metadata header.');
  }
  if (!Array.isArray(snapshot.regions) || !Array.isArray(snapshot.campaigns)) {
    throw new Error('Backup snapshot is incomplete: missing core regions or campaigns datasets.');
  }

  // Always take a pre-restore safety backup before touching the database
  const preBackup = await createSnapshotFile(
    db,
    actorId,
    actorUsername,
    'PRE_RESTORE_SAFETY',
    'Automatic pre-restore safety snapshot'
  );

  let tablesRestored = 0;
  let rowsRestored = 0;

  await db.transaction(async (tx) => {
    for (const tbl of RESTORE_DELETE_ORDER) {
      if (Array.isArray(snapshot[tbl])) {
        await tx.execute(`DELETE FROM ${tbl}`);
      }
    }

    for (const tbl of RESTORE_INSERT_ORDER) {
      const rows = snapshot[tbl];
      if (Array.isArray(rows)) {
        const count = await insertRowsIntoTable(tx, tbl, rows as Array<Record<string, unknown>>);
        tablesRestored++;
        rowsRestored += count;
      }
    }

    // Restore non-active user accounts safely if snapshot carries them without breaking current Super Admin session
    if (Array.isArray(snapshot.users) && Array.isArray(snapshot.user_geographical_assignments)) {
      const existingUsers = await tx.query<{ id: number; username: string }>(`SELECT id, username FROM users`);
      const existingById = new Set(existingUsers.map((u) => Number(u.id)));
      const existingByName = new Set(existingUsers.map((u) => u.username.toLowerCase()));
      for (const u of snapshot.users as Array<Record<string, unknown>>) {
        const uid = Number(u.id);
        const uname = String(u.username || '').toLowerCase();
        if (existingById.has(uid) || existingByName.has(uname)) continue;
        if (!u.password_hash) continue;
        await insertRowsIntoTable(tx, 'users', [u]);
        rowsRestored++;
      }
      for (const ga of snapshot.user_geographical_assignments as Array<Record<string, unknown>>) {
        const uid = Number(ga.user_id);
        if (existingById.has(uid)) continue;
        const userExists = await tx.queryOne<{ id: number }>(`SELECT id FROM users WHERE id = $1`, [uid]);
        if (userExists) {
          await insertRowsIntoTable(tx, 'user_geographical_assignments', [ga]);
          rowsRestored++;
        }
      }
    }

    // Restore user-linked history & notifications safely after missing users are restored
    if (Array.isArray(snapshot.branding_history)) {
      const validUserIds = new Set(
        (await tx.query<{ id: number }>(`SELECT id FROM users`)).map((u) => Number(u.id))
      );
      const safeHistory = (snapshot.branding_history as Array<Record<string, unknown>>).map((row) => ({
        ...row,
        actor_user_id: row.actor_user_id != null && validUserIds.has(Number(row.actor_user_id)) ? row.actor_user_id : actorId,
      }));
      rowsRestored += await insertRowsIntoTable(tx, 'branding_history', safeHistory);
      tablesRestored++;
    }
    if (Array.isArray(snapshot.notifications)) {
      const validUserIds = new Set(
        (await tx.query<{ id: number }>(`SELECT id FROM users`)).map((u) => Number(u.id))
      );
      const safeNotes = (snapshot.notifications as Array<Record<string, unknown>>).filter(
        (row) => row.recipient_user_id != null && validUserIds.has(Number(row.recipient_user_id))
      );
      rowsRestored += await insertRowsIntoTable(tx, 'notifications', safeNotes);
      tablesRestored++;
    }

    // Sync Postgres sequences if running in PostgreSQL mode
    if (tx.dialect === 'postgres') {
      for (const tbl of [...RESTORE_INSERT_ORDER, 'users', 'user_geographical_assignments', 'branding_history', 'notifications']) {
        if (['system_settings', 'email_notification_settings', 'email_templates'].includes(tbl)) continue;
        await tx
          .execute(
            `SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), COALESCE((SELECT MAX(id) FROM ${tbl}), 1), true)`
          )
          .catch(() => undefined);
      }
    }
  });

  return { tablesRestored, rowsRestored, preRestoreBackupFile: preBackup.fileName };
}

export function registerSystemAdminRoutes(router: Router, db: DbClient): void {
  // 1. Role-Based Settings Visibility (SUPER_ADMIN only)
  router.get('/settings-visibility', requireSuperAdmin, async (_req: Request, res: Response) => {
    const roles = await db.query<{ id: number; code: string; name: string; description: string }>(
      `SELECT id, code, name, description FROM roles ORDER BY id`
    );
    const rows = await db.query<{ role_code: string; section_key: string; is_visible: number }>(
      `SELECT role_code, section_key, is_visible FROM role_settings_visibility`
    );

    const matrix: Record<string, Record<string, boolean>> = {};
    for (const r of roles) {
      matrix[r.code] = {};
      for (const s of CONFIGURABLE_SETTINGS_SECTIONS) {
        matrix[r.code][s.key] = true;
      }
    }
    for (const row of rows) {
      if (row.role_code === 'SUPER_ADMIN') continue;
      if (!matrix[row.role_code]) matrix[row.role_code] = {};
      matrix[row.role_code][row.section_key] = Boolean(row.is_visible);
    }

    res.json({
      roles,
      sections: CONFIGURABLE_SETTINGS_SECTIONS,
      matrix,
    });
  });

  router.put('/settings-visibility', requireSuperAdmin, async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { updates } = req.body ?? {};
    if (!Array.isArray(updates) || updates.length === 0) {
      res.status(400).json({ detail: 'updates array is required.' });
      return;
    }

    const validSectionKeys = new Set(CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key));
    const now = new Date().toISOString();
    let applied = 0;

    await db.transaction(async (tx) => {
      for (const item of updates) {
        const roleCode = String(item.roleCode || '').trim();
        const sectionKey = String(item.sectionKey || '').trim();
        if (!roleCode || roleCode === 'SUPER_ADMIN') continue; // Super Admin always retains unrestricted access
        if (!validSectionKeys.has(sectionKey)) continue;
        const visibleInt = item.isVisible ? 1 : 0;

        const existing = await tx.queryOne<{ id: number }>(
          `SELECT id FROM role_settings_visibility WHERE role_code = $1 AND section_key = $2`,
          [roleCode, sectionKey]
        );
        if (existing) {
          await tx.execute(
            `UPDATE role_settings_visibility SET is_visible = $1, updated_by = $2, updated_at = $3 WHERE id = $4`,
            [visibleInt, actor.id, now, existing.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO role_settings_visibility (role_code, section_key, is_visible, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [roleCode, sectionKey, visibleInt, actor.id, now]
          );
        }
        applied++;
      }
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'ROLE_SETTINGS_VISIBILITY_UPDATED',
      entityType: 'role_settings_visibility',
      afterState: { applied, updates: updates.filter((u: { roleCode?: string }) => u.roleCode !== 'SUPER_ADMIN') },
      req,
    });

    res.json({ ok: true, applied });
  });

  // 2. Complete Data Backup & Restore (Strictly SUPER_ADMIN only)
  router.get('/backups', requireSuperAdmin, async (_req: Request, res: Response) => {
    const backups = await db.query(
      `SELECT br.*, u.full_name AS triggered_by_name
       FROM backup_records br
       LEFT JOIN users u ON u.id = br.triggered_by
       ORDER BY br.created_at DESC, br.id DESC LIMIT 50`
    );
    res.json({
      backups,
      backupEnabled: process.env.ENABLE_BACKUP?.toLowerCase() !== 'false',
      dialect: db.dialect,
    });
  });

  router.post('/backups/snapshot', requireSuperAdmin, async (req: Request, res: Response) => {
    const actor = req.authUser!;
    if (process.env.ENABLE_BACKUP?.toLowerCase() === 'false') {
      res.status(400).json({ detail: 'Manual backups are disabled via ENABLE_BACKUP=false.' });
      return;
    }

    const notes = String(req.body?.notes || 'Complete Super Administrator system & campaign backup');
    const created = await createSnapshotFile(db, actor.id, actor.username, 'COMPLETE_FULL_BACKUP', notes);

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'DATABASE_BACKUP_CREATED',
      entityType: 'backup_records',
      entityId: created.id,
      afterState: { fileName: created.fileName, checksum: created.checksum, sizeBytes: created.sizeBytes },
      req,
    });

    res.status(201).json({
      id: created.id,
      fileName: created.fileName,
      checksum: created.checksum,
      sizeBytes: created.sizeBytes,
    });
  });

  router.get('/backups/:id/download', requireSuperAdmin, async (req: Request, res: Response) => {
    const backup = await db.queryOne<{ id: number; file_name: string }>(
      `SELECT id, file_name FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }
    const format = String(req.query.format || 'json').toLowerCase();
    const safeName = path.basename(backup.file_name);
    const fullPath = path.resolve(getBackupDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ detail: 'Backup file no longer exists on disk.' });
      return;
    }

    if (format === 'zip') {
      const jsonRaw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(jsonRaw) as Record<string, unknown>;
      const zipEntries: Array<{ name: string; data: Buffer }> = [
        { name: safeName, data: Buffer.from(jsonRaw, 'utf8') },
      ];
      const csvTables = [
        'daily_reports',
        'vaccination_records',
        'vaccine_inventory',
        'surveillance_alerts',
        'security_affected_areas',
        'campaign_targets',
        'vaccination_teams',
        'social_mobilization_records',
        'zero_dose_records',
        'campaigns',
      ];
      for (const t of csvTables) {
        if (Array.isArray(parsed[t])) {
          const csvText = rowsToCsv(parsed[t] as Array<Record<string, unknown>>);
          zipEntries.push({ name: `csv/${t}.csv`, data: Buffer.from(csvText, 'utf8') });
        }
      }
      const zipBuf = buildZipBuffer(zipEntries);
      const zipName = safeName.replace(/\.json$/i, '.zip');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
      res.send(zipBuf);
      return;
    }

    if (format === 'db' && db.dialect === 'sqlite') {
      const sqlitePath = resolveSqliteDbPath();
      if (!fs.existsSync(sqlitePath)) {
        res.status(404).json({ detail: 'Embedded SQLite database file unavailable.' });
        return;
      }
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName.replace(/\.json$/i, '.db')}"`);
      res.sendFile(sqlitePath);
      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.sendFile(fullPath);
  });

  router.post('/backups/:id/restore', requireSuperAdmin, async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { confirmationText } = req.body ?? {};
    if (String(confirmationText || '').trim() !== 'RESTORE_CONFIRMED') {
      res.status(400).json({ detail: 'Explicit confirmation phrase "RESTORE_CONFIRMED" is required.' });
      return;
    }

    const backup = await db.queryOne<{ id: number; file_name: string; checksum_sha256: string }>(
      `SELECT id, file_name, checksum_sha256 FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }

    const safeName = path.basename(backup.file_name);
    const fullPath = path.resolve(getBackupDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ detail: 'Backup file missing on disk.' });
      return;
    }

    const raw = fs.readFileSync(fullPath, 'utf8');
    const actualChecksum = crypto.createHash('sha256').update(raw).digest('hex');
    if (backup.checksum_sha256 && actualChecksum !== backup.checksum_sha256) {
      res.status(400).json({ detail: 'Backup integrity verification failed (SHA-256 mismatch).' });
      return;
    }

    let snapshot: Record<string, unknown>;
    try {
      snapshot = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      res.status(400).json({ detail: 'Corrupted backup JSON archive.' });
      return;
    }

    try {
      const outcome = await applySnapshotRestore(db, snapshot, actor.id, actor.username);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'DATABASE_RESTORED_FROM_BACKUP',
        entityType: 'backup_records',
        entityId: backup.id,
        afterState: { fileName: backup.file_name, ...outcome },
        req,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Restore failed.' });
    }
  });

  router.post(
    '/backups/restore-upload',
    requireSuperAdmin,
    restoreUpload.single('file'),
    async (req: Request, res: Response) => {
      const actor = req.authUser!;
      const confirmationText = String(req.body?.confirmationText || '').trim();
      if (confirmationText !== 'RESTORE_CONFIRMED') {
        res.status(400).json({ detail: 'Explicit confirmation phrase "RESTORE_CONFIRMED" is required.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ detail: 'Backup JSON file is required.' });
        return;
      }

      let snapshot: Record<string, unknown>;
      try {
        snapshot = JSON.parse(req.file.buffer.toString('utf8')) as Record<string, unknown>;
      } catch {
        res.status(400).json({ detail: 'Uploaded file is not valid JSON.' });
        return;
      }

      try {
        const outcome = await applySnapshotRestore(db, snapshot, actor.id, actor.username);
        await recordAuditLog(db, {
          actorUserId: actor.id,
          actorUsername: actor.username,
          action: 'DATABASE_RESTORED_FROM_UPLOAD',
          entityType: 'backup_records',
          afterState: { uploadedFilename: req.file.originalname, ...outcome },
          req,
        });
        res.json({ ok: true, ...outcome });
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : 'Backup restore failed.' });
      }
    }
  );

  // 3. Reset Submitted Campaign Data (Strictly SUPER_ADMIN only)
  router.post('/data-reset', requireSuperAdmin, async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { confirmationText, campaignId } = req.body ?? {};
    if (String(confirmationText || '').trim() !== 'RESET SUBMITTED DATA') {
      res.status(400).json({ detail: 'Explicit confirmation phrase "RESET SUBMITTED DATA" is required.' });
      return;
    }

    const targetCampaignId = campaignId ? Number(campaignId) : null;
    if (targetCampaignId) {
      const cExists = await db.queryOne<{ id: number }>(`SELECT id FROM campaigns WHERE id = $1`, [targetCampaignId]);
      if (!cExists) {
        res.status(404).json({ detail: 'Specified campaign not found.' });
        return;
      }
    }

    // Automatic pre-reset safety backup
    const safetyBackup = await createSnapshotFile(
      db,
      actor.id,
      actor.username,
      'PRE_RESET_SAFETY',
      `Automatic safety backup before submitted data reset (${targetCampaignId ? `campaignId=${targetCampaignId}` : 'ALL'})`
    );

    const deletedCounts: Record<string, number> = {};

    await db.transaction(async (tx) => {
      if (targetCampaignId) {
        const reportFilter = `daily_report_id IN (SELECT id FROM daily_reports WHERE campaign_id = $1)`;
        deletedCounts.report_approvals = (await tx.execute(`DELETE FROM report_approvals WHERE ${reportFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.report_correction_requests = (await tx.execute(`DELETE FROM report_correction_requests WHERE ${reportFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.report_submissions = (await tx.execute(`DELETE FROM report_submissions WHERE ${reportFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.vaccination_records = (await tx.execute(`DELETE FROM vaccination_records WHERE ${reportFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.vaccine_inventory = (await tx.execute(`DELETE FROM vaccine_inventory WHERE ${reportFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.vaccine_transactions = (await tx.execute(`DELETE FROM vaccine_transactions WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.surveillance_alerts = (await tx.execute(`DELETE FROM surveillance_alerts WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.zero_dose_records = (await tx.execute(`DELETE FROM zero_dose_records WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.under_vaccinated_records = (await tx.execute(`DELETE FROM under_vaccinated_records WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.vaccination_teams = (await tx.execute(`DELETE FROM vaccination_teams WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.social_mobilization_records = (await tx.execute(`DELETE FROM social_mobilization_records WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.operational_alerts = (await tx.execute(`DELETE FROM operational_alerts WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.daily_reports = (await tx.execute(`DELETE FROM daily_reports WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
        deletedCounts.import_batches = (
          await tx.execute(`DELETE FROM import_batches WHERE campaign_id = $1 AND import_type <> 'BASELINE_MASTER_SEED'`, [targetCampaignId])
        ).rowCount;
        deletedCounts.security_areas_reset = (
          await tx.execute(
            `UPDATE security_affected_areas SET accessibility_status = 'UNDER_ASSESSMENT', unreached_population = 0, responsible_officer_id = NULL, responsible_officer_name = NULL WHERE campaign_id = $1`,
            [targetCampaignId]
          )
        ).rowCount;
      } else {
        deletedCounts.report_approvals = (await tx.execute(`DELETE FROM report_approvals`)).rowCount;
        deletedCounts.report_correction_requests = (await tx.execute(`DELETE FROM report_correction_requests`)).rowCount;
        deletedCounts.report_submissions = (await tx.execute(`DELETE FROM report_submissions`)).rowCount;
        deletedCounts.vaccination_records = (await tx.execute(`DELETE FROM vaccination_records`)).rowCount;
        deletedCounts.vaccine_inventory = (await tx.execute(`DELETE FROM vaccine_inventory`)).rowCount;
        deletedCounts.vaccine_transactions = (await tx.execute(`DELETE FROM vaccine_transactions`)).rowCount;
        deletedCounts.surveillance_alerts = (await tx.execute(`DELETE FROM surveillance_alerts`)).rowCount;
        deletedCounts.zero_dose_records = (await tx.execute(`DELETE FROM zero_dose_records`)).rowCount;
        deletedCounts.under_vaccinated_records = (await tx.execute(`DELETE FROM under_vaccinated_records`)).rowCount;
        deletedCounts.vaccination_teams = (await tx.execute(`DELETE FROM vaccination_teams`)).rowCount;
        deletedCounts.social_mobilization_records = (await tx.execute(`DELETE FROM social_mobilization_records`)).rowCount;
        deletedCounts.operational_alerts = (await tx.execute(`DELETE FROM operational_alerts`)).rowCount;
        deletedCounts.daily_reports = (await tx.execute(`DELETE FROM daily_reports`)).rowCount;
        deletedCounts.import_batches = (
          await tx.execute(`DELETE FROM import_batches WHERE import_type <> 'BASELINE_MASTER_SEED'`)
        ).rowCount;
        deletedCounts.security_areas_reset = (
          await tx.execute(
            `UPDATE security_affected_areas SET accessibility_status = 'UNDER_ASSESSMENT', unreached_population = 0, responsible_officer_id = NULL, responsible_officer_name = NULL`
          )
        ).rowCount;
      }
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SUBMITTED_CAMPAIGN_DATA_RESET',
      entityType: 'campaigns',
      entityId: targetCampaignId,
      afterState: {
        scope: targetCampaignId ? `campaign:${targetCampaignId}` : 'ALL_OPERATIONAL',
        safetyBackupFile: safetyBackup.fileName,
        deletedCounts,
        retained: ['users', 'roles', 'geography', 'campaigns', 'campaign_years', 'campaign_rounds', 'campaign_targets', 'branding_settings', 'system_settings', 'smtp_configurations'],
      },
      req,
    });

    res.json({
      ok: true,
      safetyBackupFile: safetyBackup.fileName,
      deletedCounts,
    });
  });
}
