import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Request, Response, Router } from 'express';
import multer from 'multer';
import { getBackupDir, resolveSqliteDbPath, type DbClient } from '../db/client.ts';
import { recordAuditLog, requireSuperAdmin } from '../middleware/auth.ts';
import { CONFIGURABLE_SETTINGS_SECTIONS } from '../services/brandingService.ts';
import {
  createSnapshotFile,
  getBackupHealth,
  normalizeSnapshotPayload,
  reconcileDiskBackups,
  restoreSnapshotSafely,
  runScheduledBackupIfDue,
  saveBackupScheduleConfig,
  validateBackupPayload,
} from '../services/backupService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

export { createSnapshotFile };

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

function loadBackupSnapshotFromDisk(fileName: string, expectedChecksum?: string | null) {
  const safeName = path.basename(fileName);
  const fullPath = path.resolve(getBackupDir(), safeName);
  const resolvedBackupDir = path.resolve(getBackupDir());
  if (!fullPath.startsWith(resolvedBackupDir + path.sep) && fullPath !== resolvedBackupDir) {
    throw new Error('Invalid backup file path.');
  }
  if (!fs.existsSync(fullPath)) {
    throw new Error('Backup file no longer exists on disk.');
  }
  const raw = fs.readFileSync(fullPath, 'utf8');
  const actualChecksum = crypto.createHash('sha256').update(raw).digest('hex');
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    throw new Error('Corrupted backup archive: file is not valid JSON.');
  }
  return {
    safeName,
    fullPath,
    actualChecksum,
    expectedChecksum: expectedChecksum || null,
    snapshot,
  };
}

export function registerSystemAdminRoutes(router: Router, db: DbClient): void {
  // 1. Role-Based Settings Visibility (SUPER_ADMIN only)
  router.get('/settings-visibility', requireSuperAdmin, asyncHandler(async (_req: Request, res: Response) => {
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
  }));

  router.put('/settings-visibility', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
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
  }));

  // 2. Complete Data Backup & Restore (Strictly SUPER_ADMIN only)
  router.get('/backups', requireSuperAdmin, asyncHandler(async (_req: Request, res: Response) => {
    const reconciledCount = await reconcileDiskBackups(db).catch(() => 0);
    const backups = await db.query<Record<string, unknown>>(
      `SELECT br.*, COALESCE(u.full_name, u.username, 'System Scheduler') AS triggered_by_name
       FROM backup_records br
       LEFT JOIN users u ON u.id = br.triggered_by
       ORDER BY br.created_at DESC, br.id DESC LIMIT 100`
    );
    const backupDir = path.resolve(getBackupDir());
    const enriched = backups.map((b) => {
      const safeName = path.basename(String(b.file_name || ''));
      const fullPath = safeName ? path.resolve(backupDir, safeName) : '';
      const insideDir = Boolean(fullPath && fullPath.startsWith(backupDir + path.sep));
      const existsOnDisk = insideDir && fs.existsSync(fullPath);
      let checksumStatus: 'VERIFIED' | 'MISMATCH' | 'MISSING_FILE' | 'UNCHECKED' = 'UNCHECKED';
      if (!existsOnDisk) {
        checksumStatus = 'MISSING_FILE';
      } else if (b.checksum_sha256) {
        try {
          const actual = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
          checksumStatus = actual === String(b.checksum_sha256) ? 'VERIFIED' : 'MISMATCH';
        } catch {
          checksumStatus = 'UNCHECKED';
        }
      }
      let validationSummary: Record<string, unknown> = {};
      try {
        validationSummary = b.validation_summary_json ? JSON.parse(String(b.validation_summary_json)) : {};
      } catch {
        validationSummary = {};
      }
      return { ...b, existsOnDisk, checksumStatus, validationSummary };
    });

    const health = await getBackupHealth(db);
    res.json({
      backups: enriched,
      reconciledCount,
      backupEnabled: process.env.ENABLE_BACKUP?.toLowerCase() !== 'false',
      dialect: db.dialect,
      health,
    });
  }));

  router.post('/backups/snapshot', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    if (process.env.ENABLE_BACKUP?.toLowerCase() === 'false') {
      res.status(400).json({ detail: 'Manual backups are disabled via ENABLE_BACKUP=false.' });
      return;
    }

    const notes = String(req.body?.notes || 'Complete Super Administrator system & campaign backup');
    try {
      const created = await createSnapshotFile(db, actor.id, actor.username, 'COMPLETE_FULL_BACKUP', notes, false);

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'DATABASE_BACKUP_CREATED',
        entityType: 'backup_records',
        entityId: created.id,
        afterState: {
          fileName: created.fileName,
          checksum: created.checksum,
          sizeBytes: created.sizeBytes,
          totalRows: created.validation.totalRows,
        },
        req,
      });

      res.status(201).json({
        id: created.id,
        fileName: created.fileName,
        checksum: created.checksum,
        sizeBytes: created.sizeBytes,
        validation: created.validation,
      });
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : 'Failed to create verified backup snapshot.' });
    }
  }));

  router.put('/backups/schedule', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { enabled, intervalHours, retentionCount, runNow } = req.body ?? {};
    const schedule = await saveBackupScheduleConfig(
      db,
      {
        enabled: Boolean(enabled),
        intervalHours: Number(intervalHours || 24),
        retentionCount: Number(retentionCount || 15),
      },
      actor.id
    );

    let immediateBackup: { id: number; fileName: string; sizeBytes: number } | null = null;
    if (runNow) {
      const created = await runScheduledBackupIfDue(db, true, actor.id, actor.username);
      if (created) {
        immediateBackup = { id: created.id, fileName: created.fileName, sizeBytes: created.sizeBytes };
      }
    }

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'BACKUP_SCHEDULE_UPDATED',
      entityType: 'system_settings',
      afterState: { schedule, immediateBackup },
      req,
    });

    res.json({ ok: true, schedule: await getBackupHealth(db).then((h) => h.schedule), immediateBackup });
  }));

  router.post('/backups/:id/validate', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const backup = await db.queryOne<{ id: number; file_name: string; checksum_sha256: string }>(
      `SELECT id, file_name, checksum_sha256 FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }

    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const report = validateBackupPayload(db, loaded.snapshot, {
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum,
      });
      const now = new Date().toISOString();
      const status = report.valid ? (report.warnings.length > 0 ? 'WARNINGS' : 'VALIDATED') : 'FAILED';

      await db.execute(
        `UPDATE backup_records
         SET validation_status = $1, last_validated_at = $2, validation_summary_json = $3
         WHERE id = $4`,
        [
          status,
          now,
          JSON.stringify({
            totalRows: report.totalRows,
            tablesCount: Object.keys(report.tableCounts).length,
            errors: report.errors,
            warnings: report.warnings,
          }),
          backup.id,
        ]
      );

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'DATABASE_BACKUP_VALIDATED',
        entityType: 'backup_records',
        entityId: backup.id,
        afterState: { fileName: backup.file_name, validationStatus: status, valid: report.valid, totalRows: report.totalRows },
        req,
      });

      res.json({ ok: true, validationStatus: status, report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation failed.';
      await db.execute(
        `UPDATE backup_records SET validation_status = 'FAILED', last_validated_at = $1, validation_summary_json = $2 WHERE id = $3`,
        [new Date().toISOString(), JSON.stringify({ errors: [msg], warnings: [] }), backup.id]
      );
      res.status(400).json({ detail: msg });
    }
  }));

  router.get('/backups/:id/preview', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const backup = await db.queryOne<{ id: number; file_name: string; checksum_sha256: string; created_at: string; backup_type: string }>(
      `SELECT id, file_name, checksum_sha256, created_at, backup_type FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }

    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const report = validateBackupPayload(db, loaded.snapshot, {
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum,
      });
      res.json({
        backupId: backup.id,
        fileName: backup.file_name,
        backupType: backup.backup_type,
        createdAt: backup.created_at,
        checksumSha256: loaded.actualChecksum,
        report,
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Failed to load backup preview.' });
    }
  }));

  router.post(
    '/backups/preview-upload',
    requireSuperAdmin,
    restoreUpload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      if (!req.file) {
        res.status(400).json({ detail: 'Backup JSON file is required for preview.' });
        return;
      }
      const raw = req.file.buffer.toString('utf8');
      const actualChecksum = crypto.createHash('sha256').update(raw).digest('hex');
      let snapshot: unknown;
      try {
        snapshot = JSON.parse(raw);
      } catch {
        res.status(400).json({ detail: 'Uploaded file is not valid JSON.' });
        return;
      }
      const report = validateBackupPayload(db, snapshot, { actualChecksum });
      res.json({
        fileName: req.file.originalname,
        sizeBytes: req.file.size,
        checksumSha256: actualChecksum,
        report,
      });
    })
  );

  router.get('/backups/:id/download', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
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
      const normalized = normalizeSnapshotPayload(parsed);
      const tableSource = normalized ? normalized.tables : parsed;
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
        'administrative_structure_units',
        'administrative_unit_mappings',
        'roles',
        'permissions',
        'users',
      ];
      for (const t of csvTables) {
        if (Array.isArray(tableSource[t])) {
          const csvText = rowsToCsv(tableSource[t] as Array<Record<string, unknown>>);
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
  }));

  router.post('/backups/:id/restore', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { confirmationText, simulateFailure } = req.body ?? {};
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

    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const outcome = await restoreSnapshotSafely(db, loaded.snapshot as Record<string, unknown>, {
        actorId: actor.id,
        actorUsername: actor.username,
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum,
        simulateFailure: Boolean(simulateFailure),
      });

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'DATABASE_RESTORED_FROM_BACKUP',
        entityType: 'backup_records',
        entityId: backup.id,
        afterState: {
          fileName: backup.file_name,
          tablesRestored: outcome.tablesRestored,
          rowsRestored: outcome.rowsRestored,
          preRestoreBackupFile: outcome.preRestoreBackupFile,
          integrityCheckOk: outcome.integrityCheckOk,
        },
        req,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Restore failed.' });
    }
  }));

  router.post(
    '/backups/restore-upload',
    requireSuperAdmin,
    restoreUpload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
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

      const raw = req.file.buffer.toString('utf8');
      const actualChecksum = crypto.createHash('sha256').update(raw).digest('hex');
      let snapshot: Record<string, unknown>;
      try {
        snapshot = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        res.status(400).json({ detail: 'Uploaded file is not valid JSON.' });
        return;
      }

      try {
        const outcome = await restoreSnapshotSafely(db, snapshot, {
          actorId: actor.id,
          actorUsername: actor.username,
          actualChecksum,
        });
        await recordAuditLog(db, {
          actorUserId: actor.id,
          actorUsername: actor.username,
          action: 'DATABASE_RESTORED_FROM_UPLOAD',
          entityType: 'backup_records',
          afterState: {
            uploadedFilename: req.file.originalname,
            tablesRestored: outcome.tablesRestored,
            rowsRestored: outcome.rowsRestored,
            preRestoreBackupFile: outcome.preRestoreBackupFile,
            integrityCheckOk: outcome.integrityCheckOk,
          },
          req,
        });
        res.json({ ok: true, ...outcome });
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : 'Backup restore failed.' });
      }
    })
  );

  router.delete('/backups/:id', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const backupId = Number(req.params.id);
    const confirmBody = req.body ?? {};
    if (confirmBody.confirm !== true && String(confirmBody.confirmationText || '').trim() !== 'DELETE_BACKUP_CONFIRMED') {
      res.status(400).json({ detail: 'Explicit confirmation is required to delete a backup snapshot.' });
      return;
    }

    const backup = await db.queryOne<{ id: number; file_name: string; backup_type: string; size_bytes: number }>(
      `SELECT id, file_name, backup_type, size_bytes FROM backup_records WHERE id = $1`,
      [backupId]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }

    const safeName = path.basename(backup.file_name);
    const backupDir = path.resolve(getBackupDir());
    const fullPath = path.resolve(backupDir, safeName);
    if ((fullPath.startsWith(backupDir + path.sep) || fullPath === backupDir) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
    // Also remove any paired physical .db snapshot if present
    const pairedDbPath = path.resolve(backupDir, safeName.replace(/\.json$/i, '.db'));
    if (pairedDbPath !== fullPath && pairedDbPath.startsWith(backupDir + path.sep) && fs.existsSync(pairedDbPath)) {
      fs.unlinkSync(pairedDbPath);
    }

    await db.execute(`DELETE FROM backup_records WHERE id = $1`, [backupId]);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'DATABASE_BACKUP_DELETED',
      entityType: 'backup_records',
      entityId: backupId,
      beforeState: backup,
      req,
    });

    res.json({ ok: true, deletedId: backupId, fileName: safeName });
  }));

  // 3a. Pre-execution preview of Reset Submitted Campaign Data (Strictly SUPER_ADMIN only)
  router.get('/data-reset/preview', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const targetCampaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    if (targetCampaignId) {
      const cExists = await db.queryOne<{ id: number; name: string }>(`SELECT id, name FROM campaigns WHERE id = $1`, [targetCampaignId]);
      if (!cExists) {
        res.status(404).json({ detail: 'Specified campaign not found.' });
        return;
      }
    }

    const countTable = async (sql: string, params: unknown[] = []): Promise<number> => {
      const row = await db.queryOne<{ cnt: number }>(sql, params);
      return Number(row?.cnt || 0);
    };

    const reportSubquery = `daily_report_id IN (SELECT id FROM daily_reports WHERE campaign_id = $1)`;
    const syncSubquery = `sync_job_id IN (SELECT id FROM excel_sync_jobs WHERE campaign_id = $1)`;

    const tableCounts: Array<{ table: string; label: string; count: number; action: 'DELETE' | 'RESET' }> = targetCampaignId
      ? [
          { table: 'daily_reports', label: 'Daily Campaign Reports', count: await countTable(`SELECT COUNT(*) AS cnt FROM daily_reports WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'vaccination_records', label: 'Vaccination Cohort Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccination_records WHERE ${reportSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'vaccine_inventory', label: 'Vaccine Stock & Wastage', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccine_inventory WHERE ${reportSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'vaccine_transactions', label: 'Vaccine Ledger Transactions', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccine_transactions WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'surveillance_alerts', label: 'AFP / AEFI Surveillance Alerts', count: await countTable(`SELECT COUNT(*) AS cnt FROM surveillance_alerts WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'zero_dose_records', label: 'Zero-Dose Children Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM zero_dose_records WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'under_vaccinated_records', label: 'Under-Vaccinated Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM under_vaccinated_records WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'vaccination_teams', label: 'Vaccination Team Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccination_teams WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'social_mobilization_records', label: 'Social Mobilization Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM social_mobilization_records WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'operational_alerts', label: 'Operational Early Warnings', count: await countTable(`SELECT COUNT(*) AS cnt FROM operational_alerts WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'report_submissions', label: 'Report Submission Snapshots', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_submissions WHERE ${reportSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'report_approvals', label: 'Report Approval History', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_approvals WHERE ${reportSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'report_correction_requests', label: 'Report Correction Requests', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_correction_requests WHERE ${reportSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'excel_sync_changes', label: 'Excel Sync Change Journal', count: await countTable(`SELECT COUNT(*) AS cnt FROM excel_sync_changes WHERE ${syncSubquery}`, [targetCampaignId]), action: 'DELETE' },
          { table: 'excel_sync_jobs', label: 'Excel Sync Job History', count: await countTable(`SELECT COUNT(*) AS cnt FROM excel_sync_jobs WHERE campaign_id = $1`, [targetCampaignId]), action: 'DELETE' },
          { table: 'import_batches', label: 'Uploaded Import Batches (non-baseline)', count: await countTable(`SELECT COUNT(*) AS cnt FROM import_batches WHERE campaign_id = $1 AND import_type <> 'BASELINE_MASTER_SEED'`, [targetCampaignId]), action: 'DELETE' },
          { table: 'security_affected_areas', label: 'Security-Affected Areas (status reset)', count: await countTable(`SELECT COUNT(*) AS cnt FROM security_affected_areas WHERE campaign_id = $1`, [targetCampaignId]), action: 'RESET' },
        ]
      : [
          { table: 'daily_reports', label: 'Daily Campaign Reports', count: await countTable(`SELECT COUNT(*) AS cnt FROM daily_reports`), action: 'DELETE' },
          { table: 'vaccination_records', label: 'Vaccination Cohort Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccination_records`), action: 'DELETE' },
          { table: 'vaccine_inventory', label: 'Vaccine Stock & Wastage', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccine_inventory`), action: 'DELETE' },
          { table: 'vaccine_transactions', label: 'Vaccine Ledger Transactions', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccine_transactions`), action: 'DELETE' },
          { table: 'surveillance_alerts', label: 'AFP / AEFI Surveillance Alerts', count: await countTable(`SELECT COUNT(*) AS cnt FROM surveillance_alerts`), action: 'DELETE' },
          { table: 'zero_dose_records', label: 'Zero-Dose Children Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM zero_dose_records`), action: 'DELETE' },
          { table: 'under_vaccinated_records', label: 'Under-Vaccinated Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM under_vaccinated_records`), action: 'DELETE' },
          { table: 'vaccination_teams', label: 'Vaccination Team Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM vaccination_teams`), action: 'DELETE' },
          { table: 'social_mobilization_records', label: 'Social Mobilization Records', count: await countTable(`SELECT COUNT(*) AS cnt FROM social_mobilization_records`), action: 'DELETE' },
          { table: 'operational_alerts', label: 'Operational Early Warnings', count: await countTable(`SELECT COUNT(*) AS cnt FROM operational_alerts`), action: 'DELETE' },
          { table: 'report_submissions', label: 'Report Submission Snapshots', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_submissions`), action: 'DELETE' },
          { table: 'report_approvals', label: 'Report Approval History', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_approvals`), action: 'DELETE' },
          { table: 'report_correction_requests', label: 'Report Correction Requests', count: await countTable(`SELECT COUNT(*) AS cnt FROM report_correction_requests`), action: 'DELETE' },
          { table: 'excel_sync_changes', label: 'Excel Sync Change Journal', count: await countTable(`SELECT COUNT(*) AS cnt FROM excel_sync_changes`), action: 'DELETE' },
          { table: 'excel_sync_jobs', label: 'Excel Sync Job History', count: await countTable(`SELECT COUNT(*) AS cnt FROM excel_sync_jobs`), action: 'DELETE' },
          { table: 'import_batches', label: 'Uploaded Import Batches (non-baseline)', count: await countTable(`SELECT COUNT(*) AS cnt FROM import_batches WHERE import_type <> 'BASELINE_MASTER_SEED'`), action: 'DELETE' },
          { table: 'security_affected_areas', label: 'Security-Affected Areas (status reset)', count: await countTable(`SELECT COUNT(*) AS cnt FROM security_affected_areas`), action: 'RESET' },
        ];

    const totalDeleteRecords = tableCounts
      .filter((t) => t.action === 'DELETE')
      .reduce((acc, t) => acc + t.count, 0);

    res.json({
      scope: targetCampaignId ? `campaign:${targetCampaignId}` : 'ALL_OPERATIONAL',
      totalDeleteRecords,
      affectedTables: tableCounts,
      retainedTables: [
        'users',
        'roles',
        'permissions',
        'role_permissions',
        'user_geographical_assignments',
        'administrative_structures',
        'administrative_structure_units',
        'regions',
        'zones',
        'woredas',
        'settlements',
        'campaign_years',
        'campaigns',
        'campaign_rounds',
        'campaign_days',
        'campaign_targets',
        'branding_settings',
        'system_settings',
        'role_settings_visibility',
        'smtp_configurations',
        'email_templates',
        'audit_logs',
        'backup_records',
      ],
    });
  }));

  // 3b. Reset Submitted Campaign Data (Strictly SUPER_ADMIN only)
  router.post('/data-reset', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { confirmationText, secondaryConfirmed, campaignId } = req.body ?? {};
    if (String(confirmationText || '').trim() !== 'RESET SUBMITTED DATA') {
      res.status(400).json({ detail: 'Explicit confirmation phrase "RESET SUBMITTED DATA" is required.' });
      return;
    }
    if (secondaryConfirmed === false) {
      res.status(400).json({ detail: 'Secondary confirmation checkbox must be acknowledged before resetting campaign data.' });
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

    // Mandatory verified automatic pre-reset safety backup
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
        const syncFilter = `sync_job_id IN (SELECT id FROM excel_sync_jobs WHERE campaign_id = $1)`;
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
        deletedCounts.excel_sync_changes = (await tx.execute(`DELETE FROM excel_sync_changes WHERE ${syncFilter}`, [targetCampaignId])).rowCount;
        deletedCounts.excel_sync_jobs = (await tx.execute(`DELETE FROM excel_sync_jobs WHERE campaign_id = $1`, [targetCampaignId])).rowCount;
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
        deletedCounts.excel_sync_changes = (await tx.execute(`DELETE FROM excel_sync_changes`)).rowCount;
        deletedCounts.excel_sync_jobs = (await tx.execute(`DELETE FROM excel_sync_jobs`)).rowCount;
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
        retained: ['users', 'roles', 'geography', 'administrative_structures', 'campaigns', 'campaign_years', 'campaign_rounds', 'campaign_targets', 'branding_settings', 'system_settings', 'smtp_configurations', 'audit_logs', 'backup_records'],
      },
      req,
    });

    res.json({
      ok: true,
      safetyBackupFile: safetyBackup.fileName,
      deletedCounts,
    });
  }));
}
