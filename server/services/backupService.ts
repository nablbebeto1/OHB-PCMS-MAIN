import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getBackupDir, resolveSqliteDbPath, type DbClient } from '../db/client.ts';
import { CURRENT_SCHEMA_VERSION } from '../db/schema.ts';
import { recordAuditLog } from '../middleware/auth.ts';

export const BACKUP_APP_VERSION = '2.0.0';

export const REQUIRED_CORE_TABLES = [
  'regions',
  'zones',
  'woredas',
  'roles',
  'permissions',
  'campaigns',
  'system_settings',
];

const SNAPSHOT_TABLES: Array<{ name: string; orderBy?: string }> = [
  { name: 'schema_migrations', orderBy: 'version' },
  { name: 'regions', orderBy: 'id' },
  { name: 'zones', orderBy: 'id' },
  { name: 'woredas', orderBy: 'id' },
  { name: 'settlements', orderBy: 'id' },
  { name: 'administrative_structures', orderBy: 'id' },
  { name: 'administrative_structure_units', orderBy: 'id' },
  { name: 'administrative_import_history', orderBy: 'id' },
  { name: 'administrative_unit_mappings', orderBy: 'id' },
  { name: 'roles', orderBy: 'id' },
  { name: 'permissions', orderBy: 'id' },
  { name: 'role_permissions' },
  { name: 'users', orderBy: 'id' },
  { name: 'user_invitations', orderBy: 'id' },
  { name: 'user_geographical_assignments', orderBy: 'id' },
  { name: 'password_reset_tokens', orderBy: 'id' },
  { name: 'campaign_years', orderBy: 'id' },
  { name: 'campaigns', orderBy: 'id' },
  { name: 'campaign_rounds', orderBy: 'id' },
  { name: 'campaign_days', orderBy: 'id' },
  { name: 'campaign_targets', orderBy: 'id' },
  { name: 'import_batches', orderBy: 'id' },
  { name: 'excel_sync_jobs', orderBy: 'id' },
  { name: 'excel_sync_changes', orderBy: 'id' },
  { name: 'daily_reports', orderBy: 'id' },
  { name: 'vaccination_records', orderBy: 'id' },
  { name: 'report_submissions', orderBy: 'id' },
  { name: 'report_approvals', orderBy: 'id' },
  { name: 'report_correction_requests', orderBy: 'id' },
  { name: 'vaccine_inventory', orderBy: 'id' },
  { name: 'vaccine_transactions', orderBy: 'id' },
  { name: 'surveillance_alerts', orderBy: 'id' },
  { name: 'security_affected_areas', orderBy: 'id' },
  { name: 'zero_dose_records', orderBy: 'id' },
  { name: 'under_vaccinated_records', orderBy: 'id' },
  { name: 'vaccination_teams', orderBy: 'id' },
  { name: 'social_mobilization_records', orderBy: 'id' },
  { name: 'operational_alerts', orderBy: 'id' },
  { name: 'system_settings', orderBy: 'key' },
  { name: 'branding_settings', orderBy: 'id' },
  { name: 'branding_assets', orderBy: 'id' },
  { name: 'branding_history', orderBy: 'id' },
  { name: 'role_settings_visibility', orderBy: 'id' },
  { name: 'smtp_configurations', orderBy: 'id' },
  { name: 'email_notification_settings', orderBy: 'event_key' },
  { name: 'email_templates', orderBy: 'event_key' },
  { name: 'email_delivery_logs', orderBy: 'id' },
  { name: 'notifications', orderBy: 'id' },
  { name: 'audit_logs', orderBy: 'id' },
];

export interface BackupMetadata {
  app: string;
  appVersion: string;
  schemaVersion: number;
  dialect: 'sqlite' | 'postgres' | string;
  migrations: Array<{ version: string; name: string; applied_at?: string }>;
  requiredTables: string[];
  backupType: string;
  createdAt: string;
  createdBy: string;
  note: string;
}

export interface BackupValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  metadata: Partial<BackupMetadata>;
  compatibility: {
    appMatch: boolean;
    dialectMatch: boolean;
    sourceDialect: string;
    targetDialect: string;
    sourceSchemaVersion: number;
    targetSchemaVersion: number;
    checksumVerified: boolean | null;
  };
  tableCounts: Record<string, number>;
  totalRows: number;
  validatedAt: string;
}

export interface BackupScheduleConfig {
  enabled: boolean;
  intervalHours: number;
  retentionCount: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

const DEFAULT_SCHEDULE_CONFIG: BackupScheduleConfig = {
  enabled: false,
  intervalHours: 24,
  retentionCount: 15,
  lastRunAt: null,
  nextRunAt: null,
};

export async function buildCompleteSnapshotPayload(
  db: DbClient,
  actorUsername: string,
  backupType = 'COMPLETE_FULL_BACKUP'
): Promise<Record<string, unknown>> {
  const migrations = await db
    .query<{ version: string; name: string; applied_at: string }>(
      `SELECT version, name, applied_at FROM schema_migrations ORDER BY version`
    )
    .catch(() => []);

  const payload: Record<string, unknown> = {
    metadata: {
      app: 'OHB-PCMS',
      appVersion: BACKUP_APP_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      dialect: db.dialect,
      migrations,
      requiredTables: REQUIRED_CORE_TABLES,
      backupType,
      createdAt: new Date().toISOString(),
      createdBy: actorUsername,
      note: 'Complete OHB-PCMS backup covering operational vaccination data, surveillance, security areas, teams, vaccines, New & Old administrative structures, user accounts, invitations, branding, SMTP/email configs, and system settings.',
    } satisfies BackupMetadata,
  };

  for (const tbl of SNAPSHOT_TABLES) {
    const orderSql = tbl.orderBy ? ` ORDER BY ${tbl.orderBy}` : '';
    payload[tbl.name] = await db.query(`SELECT * FROM ${tbl.name}${orderSql}`);
  }

  return payload;
}

export function validateBackupPayload(
  db: DbClient,
  snapshot: unknown,
  options?: { expectedChecksum?: string | null; actualChecksum?: string | null }
): BackupValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;

  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return {
      valid: false,
      errors: ['Backup archive root must be a valid JSON object.'],
      warnings: [],
      metadata: {},
      compatibility: {
        appMatch: false,
        dialectMatch: false,
        sourceDialect: 'unknown',
        targetDialect: db.dialect,
        sourceSchemaVersion: 0,
        targetSchemaVersion: CURRENT_SCHEMA_VERSION,
        checksumVerified: null,
      },
      tableCounts: {},
      totalRows: 0,
      validatedAt: new Date().toISOString(),
    };
  }

  const record = snapshot as Record<string, unknown>;
  const meta = (record.metadata && typeof record.metadata === 'object' ? record.metadata : {}) as Partial<BackupMetadata>;
  const appMatch = meta.app === 'OHB-PCMS';
  if (!appMatch) {
    errors.push('Invalid backup archive: missing or mismatched OHB-PCMS metadata header.');
  }

  let checksumVerified: boolean | null = null;
  if (options?.expectedChecksum) {
    checksumVerified = options.expectedChecksum === options.actualChecksum;
    if (!checksumVerified) {
      errors.push('SHA-256 checksum verification failed: backup file may have been modified or corrupted.');
    }
  }

  const sourceDialect = String(meta.dialect || 'unknown');
  const dialectMatch = sourceDialect === db.dialect;
  if (sourceDialect !== 'unknown' && !dialectMatch) {
    warnings.push(`Cross-dialect snapshot: archive was created on "${sourceDialect}" and will be restored logically onto "${db.dialect}".`);
  }

  const sourceSchemaVersion = Number(meta.schemaVersion || 1);
  if (sourceSchemaVersion > CURRENT_SCHEMA_VERSION) {
    errors.push(
      `Incompatible schema version: backup schema v${sourceSchemaVersion} is newer than running application schema v${CURRENT_SCHEMA_VERSION}.`
    );
  } else if (sourceSchemaVersion < CURRENT_SCHEMA_VERSION) {
    warnings.push(
      `Older backup schema (v${sourceSchemaVersion} -> current v${CURRENT_SCHEMA_VERSION}): tables introduced in newer migrations will be preserved safely.`
    );
  }

  for (const reqTable of REQUIRED_CORE_TABLES) {
    const val = record[reqTable];
    if (!Array.isArray(val)) {
      errors.push(`Missing required table dataset "${reqTable}" in backup archive.`);
    } else if ((reqTable === 'regions' || reqTable === 'roles') && val.length === 0) {
      errors.push(`Core reference table "${reqTable}" is empty in backup archive.`);
    }
  }

  for (const [key, val] of Object.entries(record)) {
    if (key === 'metadata') continue;
    if (!Array.isArray(val)) {
      errors.push(`Corrupted dataset format for table "${key}": expected array of rows.`);
      continue;
    }
    const invalidRow = val.some((row) => !row || typeof row !== 'object' || Array.isArray(row));
    if (invalidRow) {
      errors.push(`Corrupted row entry detected inside table "${key}".`);
      continue;
    }
    tableCounts[key] = val.length;
    totalRows += val.length;
  }

  if (!Array.isArray(record.administrative_structure_units)) {
    warnings.push('Archive pre-dates New/Old Oromia Administrative Structures; existing administrative structures will be retained.');
  }
  if (!Array.isArray(record.user_invitations)) {
    warnings.push('Archive pre-dates automated user invitations table; user_invitations will be left intact.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    metadata: meta,
    compatibility: {
      appMatch,
      dialectMatch,
      sourceDialect,
      targetDialect: db.dialect,
      sourceSchemaVersion,
      targetSchemaVersion: CURRENT_SCHEMA_VERSION,
      checksumVerified,
    },
    tableCounts,
    totalRows,
    validatedAt: new Date().toISOString(),
  };
}

export async function createSnapshotFile(
  db: DbClient,
  actorId: number | null,
  actorUsername: string,
  backupType: string,
  notes: string,
  isAutomatic = false
) {
  const backupDir = getBackupDir();
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const fileName = `ohb_pcms_full_backup_${stamp}_${suffix}.json`;
  const filePath = path.resolve(backupDir, path.basename(fileName));

  const snapshot = await buildCompleteSnapshotPayload(db, actorUsername, backupType);
  const validation = validateBackupPayload(db, snapshot);
  const payloadText = JSON.stringify(snapshot, null, 2);
  fs.writeFileSync(filePath, payloadText, 'utf8');
  const checksum = crypto.createHash('sha256').update(payloadText).digest('hex');
  const sizeBytes = Buffer.byteLength(payloadText, 'utf8');
  const now = new Date().toISOString();

  // Optional binary physical SQLite safety snapshot when creating pre-restore safety snapshots
  let sqliteCopyName: string | null = null;
  if (db.dialect === 'sqlite' && backupType === 'PRE_RESTORE_SAFETY') {
    const dbFile = resolveSqliteDbPath();
    if (fs.existsSync(dbFile)) {
      sqliteCopyName = fileName.replace(/\.json$/i, '.db');
      const sqliteCopyPath = path.resolve(backupDir, sqliteCopyName);
      await db.execute(`VACUUM INTO '${sqliteCopyPath.replace(/'/g, "''")}'`).catch(() => undefined);
    }
  }

  const id = await db.insertReturningId(
    `INSERT INTO backup_records (
      backup_type, file_name, checksum_sha256, size_bytes, status, db_dialect,
      schema_version, app_version, validation_status, last_validated_at, validation_summary_json,
      is_automatic, triggered_by, notes
    ) VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      backupType,
      path.basename(fileName),
      checksum,
      sizeBytes,
      db.dialect,
      CURRENT_SCHEMA_VERSION,
      BACKUP_APP_VERSION,
      validation.valid ? 'VALIDATED' : 'WARNINGS',
      now,
      JSON.stringify({
        totalRows: validation.totalRows,
        tablesCount: Object.keys(validation.tableCounts).length,
        errors: validation.errors,
        warnings: validation.warnings,
      }),
      isAutomatic ? 1 : 0,
      actorId,
      sqliteCopyName ? `${notes} (physical snapshot: ${sqliteCopyName})` : notes,
    ]
  );

  return { id, fileName: path.basename(fileName), filePath, checksum, sizeBytes, snapshot, validation };
}

// Strict FK-safe delete order (child -> parent)
const RESTORE_DELETE_ORDER = [
  'administrative_unit_mappings',
  'administrative_import_history',
  'administrative_structure_units',
  'administrative_structures',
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
  'user_geographical_assignments',
  'user_invitations',
  'password_reset_tokens',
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

// Strict FK-safe insert order (parent -> child)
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
  'administrative_structures',
  'administrative_structure_units',
  'administrative_unit_mappings',
  'administrative_import_history',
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

const USER_REF_COLUMNS = [
  'created_by',
  'submitted_by',
  'reviewed_by',
  'approved_by',
  'uploaded_by',
  'confirmed_by',
  'rolled_back_by',
  'actor_id',
  'actor_user_id',
  'requested_by',
  'responsible_officer_id',
  'recorded_by',
  'assigned_by',
  'invited_by',
  'imported_by',
  'mapped_by',
  'updated_by',
  'acknowledged_by',
  'resolved_by',
];

const NOT_NULL_USER_REF_COLUMNS = new Set(['submitted_by', 'actor_id', 'requested_by', 'recipient_user_id']);

async function insertRowsSanitized(
  tx: DbClient,
  tableName: string,
  rows: Array<Record<string, unknown>>,
  validUserIds: Set<number>,
  fallbackActorId: number
): Promise<number> {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let inserted = 0;

  for (const rawRow of rows) {
    const row: Record<string, unknown> = { ...rawRow };

    for (const col of USER_REF_COLUMNS) {
      if (col in row && row[col] != null) {
        const uid = Number(row[col]);
        if (!validUserIds.has(uid)) {
          row[col] = NOT_NULL_USER_REF_COLUMNS.has(col) ? fallbackActorId : null;
        }
      }
    }

    if ('recipient_user_id' in row && row.recipient_user_id != null && !validUserIds.has(Number(row.recipient_user_id))) {
      continue;
    }

    // Preserve CHECK (approved_by IS NULL OR submitted_by IS NULL OR approved_by <> submitted_by)
    if (tableName === 'daily_reports' && row.approved_by != null && row.submitted_by != null && Number(row.approved_by) === Number(row.submitted_by)) {
      row.approved_by = null;
    }

    // Preserve backup_records FK if excel_sync_jobs references a deleted backup record id
    if (tableName === 'excel_sync_jobs' && row.pre_import_backup_id != null) {
      const bExists = await tx.queryOne<{ id: number }>(`SELECT id FROM backup_records WHERE id = $1`, [Number(row.pre_import_backup_id)]);
      if (!bExists) row.pre_import_backup_id = null;
    }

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

async function executeRestoreTransaction(
  db: DbClient,
  snapshot: Record<string, unknown>,
  actorId: number,
  options?: { simulateFailure?: boolean }
): Promise<{ tablesRestored: number; rowsRestored: number }> {
  let tablesRestored = 0;
  let rowsRestored = 0;

  await db.transaction(async (tx) => {
    // Capture currently preserved users' assignments in case snapshot lacks user_geographical_assignments
    const existingAssignments = await tx.query<Record<string, unknown>>(`SELECT * FROM user_geographical_assignments`);

    for (const tbl of RESTORE_DELETE_ORDER) {
      if (Array.isArray(snapshot[tbl])) {
        await tx.execute(`DELETE FROM ${tbl}`);
      } else if (tbl === 'user_geographical_assignments' && Array.isArray(snapshot.woredas)) {
        await tx.execute(`DELETE FROM user_geographical_assignments`);
      }
    }

    // Restore missing non-colliding users first so FK references in subsequent tables remain valid
    const currentUsers = await tx.query<{ id: number; username: string; email: string }>(`SELECT id, username, email FROM users`);
    const existingById = new Set(currentUsers.map((u) => Number(u.id)));
    const existingByName = new Set(currentUsers.map((u) => u.username.toLowerCase()));
    const existingByEmail = new Set(currentUsers.map((u) => u.email.toLowerCase()));

    if (Array.isArray(snapshot.users)) {
      for (const u of snapshot.users as Array<Record<string, unknown>>) {
        const uid = Number(u.id);
        const uname = String(u.username || '').toLowerCase();
        const uemail = String(u.email || '').toLowerCase();
        if (existingById.has(uid) || existingByName.has(uname) || existingByEmail.has(uemail)) continue;
        if (!u.password_hash) continue;
        const safeUser = {
          ...u,
          invitation_status: u.invitation_status || 'ACTIVATED',
        };
        await insertRowsSanitized(tx, 'users', [safeUser], existingById, actorId);
        existingById.add(uid);
        existingByName.add(uname);
        existingByEmail.add(uemail);
        rowsRestored++;
      }
    }

    const validUserIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM users`)).map((u) => Number(u.id)));

    for (const tbl of RESTORE_INSERT_ORDER) {
      const rows = snapshot[tbl];
      if (Array.isArray(rows)) {
        const count = await insertRowsSanitized(tx, tbl, rows as Array<Record<string, unknown>>, validUserIds, actorId);
        tablesRestored++;
        rowsRestored += count;
      }
    }

    // Restore geographical assignments for all valid users + preserved assignments whose geography still exists
    const validRegionIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM regions`)).map((r) => Number(r.id)));
    const validZoneIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM zones`)).map((z) => Number(z.id)));
    const validWoredaIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM woredas`)).map((w) => Number(w.id)));
    const validSettlementIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM settlements`)).map((s) => Number(s.id)));

    const assignSource = Array.isArray(snapshot.user_geographical_assignments)
      ? (snapshot.user_geographical_assignments as Array<Record<string, unknown>>)
      : existingAssignments;

    const assignedUsersFromSource = new Set<number>();
    for (const ga of assignSource) {
      const uid = Number(ga.user_id);
      if (!validUserIds.has(uid)) continue;
      if (ga.region_id != null && !validRegionIds.has(Number(ga.region_id))) continue;
      if (ga.zone_id != null && !validZoneIds.has(Number(ga.zone_id))) continue;
      if (ga.woreda_id != null && !validWoredaIds.has(Number(ga.woreda_id))) continue;
      if (ga.settlement_id != null && !validSettlementIds.has(Number(ga.settlement_id))) continue;
      await insertRowsSanitized(tx, 'user_geographical_assignments', [ga], validUserIds, actorId);
      assignedUsersFromSource.add(uid);
      rowsRestored++;
    }

    // Ensure preserved active Super Admin always retains NATIONAL assignment if not already in assignSource
    for (const preserved of existingAssignments) {
      const uid = Number(preserved.user_id);
      if (validUserIds.has(uid) && !assignedUsersFromSource.has(uid)) {
        if (preserved.scope_level === 'NATIONAL') {
          await insertRowsSanitized(tx, 'user_geographical_assignments', [{ ...preserved, id: undefined }], validUserIds, actorId);
        }
      }
    }

    if (Array.isArray(snapshot.user_invitations)) {
      const filteredInv = (snapshot.user_invitations as Array<Record<string, unknown>>).filter((inv) =>
        validUserIds.has(Number(inv.user_id))
      );
      rowsRestored += await insertRowsSanitized(tx, 'user_invitations', filteredInv, validUserIds, actorId);
      tablesRestored++;
    }

    if (Array.isArray(snapshot.branding_history)) {
      rowsRestored += await insertRowsSanitized(
        tx,
        'branding_history',
        snapshot.branding_history as Array<Record<string, unknown>>,
        validUserIds,
        actorId
      );
      tablesRestored++;
    }

    if (Array.isArray(snapshot.notifications)) {
      rowsRestored += await insertRowsSanitized(
        tx,
        'notifications',
        snapshot.notifications as Array<Record<string, unknown>>,
        validUserIds,
        actorId
      );
      tablesRestored++;
    }

    if (options?.simulateFailure) {
      throw new Error('Simulated restore transaction failure for rollback verification.');
    }

    if (tx.dialect === 'postgres') {
      const seqTables = [
        ...RESTORE_INSERT_ORDER,
        'users',
        'user_geographical_assignments',
        'user_invitations',
        'branding_history',
        'notifications',
      ];
      for (const tbl of seqTables) {
        if (['system_settings', 'email_notification_settings', 'email_templates', 'schema_migrations'].includes(tbl)) continue;
        await tx
          .execute(`SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), COALESCE((SELECT MAX(id) FROM ${tbl}), 1), true)`)
          .catch(() => undefined);
      }
    }
  });

  return { tablesRestored, rowsRestored };
}

export async function verifyDatabaseIntegrity(db: DbClient): Promise<{ ok: boolean; details: string[] }> {
  const details: string[] = [];

  if (db.dialect === 'sqlite') {
    const ic = await db.query<{ integrity_check: string }>(`PRAGMA integrity_check`);
    if (!ic.length || ic[0].integrity_check !== 'ok') {
      details.push(`SQLite integrity_check failed: ${JSON.stringify(ic)}`);
    }
    const fkc = await db.query<Record<string, unknown>>(`PRAGMA foreign_key_check`);
    if (fkc.length > 0) {
      details.push(`SQLite foreign_key_check reported ${fkc.length} constraint violation(s).`);
    }
  }

  const regionsCnt = await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM regions`);
  const rolesCnt = await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM roles`);
  const superAdminCnt = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN' AND u.is_active = 1`
  );

  if (Number(regionsCnt?.cnt || 0) === 0) details.push('Post-restore check failed: regions table is empty.');
  if (Number(rolesCnt?.cnt || 0) === 0) details.push('Post-restore check failed: roles table is empty.');
  if (Number(superAdminCnt?.cnt || 0) === 0) details.push('Post-restore check failed: no active SUPER_ADMIN user exists.');

  return { ok: details.length === 0, details };
}

export async function restoreSnapshotSafely(
  db: DbClient,
  snapshot: Record<string, unknown>,
  options: {
    actorId: number;
    actorUsername: string;
    expectedChecksum?: string | null;
    actualChecksum?: string | null;
    simulateFailure?: boolean;
  }
): Promise<{
  tablesRestored: number;
  rowsRestored: number;
  preRestoreBackupFile: string;
  validation: BackupValidationReport;
  integrityCheckOk: boolean;
}> {
  // Step 4: Validate backup archive & schema/dialect compatibility before modifying DB
  const validation = validateBackupPayload(db, snapshot, {
    expectedChecksum: options.expectedChecksum,
    actualChecksum: options.actualChecksum,
  });
  if (!validation.valid) {
    throw new Error(`Backup validation failed: ${validation.errors.join(' ')}`);
  }

  // Step 3: Create automatic pre-restore safety backup
  const preBackup = await createSnapshotFile(
    db,
    options.actorId,
    options.actorUsername,
    'PRE_RESTORE_SAFETY',
    'Automatic pre-restore safety snapshot before database restoration'
  );

  try {
    // Step 5: Transactional restore
    const outcome = await executeRestoreTransaction(db, snapshot, options.actorId, {
      simulateFailure: options.simulateFailure,
    });

    // Step 6: Post-restore integrity & constraint verification
    const integrity = await verifyDatabaseIntegrity(db);
    if (!integrity.ok) {
      throw new Error(`Post-restore integrity verification failed: ${integrity.details.join(' ')}`);
    }

    return {
      tablesRestored: outcome.tablesRestored,
      rowsRestored: outcome.rowsRestored,
      preRestoreBackupFile: preBackup.fileName,
      validation,
      integrityCheckOk: true,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unknown restore failure';
    let rollbackSucceeded = false;
    let rollbackError: string | null = null;

    // Step 7: Automatic rollback / recovery from pre-restore safety snapshot
    try {
      await executeRestoreTransaction(db, preBackup.snapshot, options.actorId);
      const postRollbackCheck = await verifyDatabaseIntegrity(db);
      if (!postRollbackCheck.ok) {
        throw new Error(postRollbackCheck.details.join(' '));
      }
      rollbackSucceeded = true;
    } catch (rbErr) {
      rollbackError = rbErr instanceof Error ? rbErr.message : 'Rollback error';
    }

    await recordAuditLog(db, {
      actorUserId: options.actorId,
      actorUsername: options.actorUsername,
      action: rollbackSucceeded ? 'DATABASE_RESTORE_FAILED_ROLLED_BACK' : 'DATABASE_RESTORE_CRITICAL_FAILURE',
      entityType: 'backup_records',
      entityId: preBackup.id,
      afterState: {
        error: errMsg,
        rollbackSucceeded,
        rollbackError,
        safetyBackupFile: preBackup.fileName,
      },
    }).catch(() => undefined);

    if (rollbackSucceeded) {
      throw new Error(
        `Restore aborted (${errMsg}). Database was automatically rolled back cleanly to pre-restore snapshot "${preBackup.fileName}".`
      );
    }
    throw new Error(
      `Restore failed (${errMsg}) and automatic rollback encountered an error (${rollbackError}). Safety snapshot retained at "${preBackup.fileName}".`
    );
  }
}

export async function getBackupScheduleConfig(db: DbClient): Promise<BackupScheduleConfig> {
  const row = await db.queryOne<{ value_json: string }>(
    `SELECT value_json FROM system_settings WHERE key = 'backup_schedule_config'`
  );
  if (!row) return { ...DEFAULT_SCHEDULE_CONFIG };
  try {
    const parsed = JSON.parse(row.value_json) as Partial<BackupScheduleConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      intervalHours: Math.max(1, Math.min(720, Number(parsed.intervalHours || 24))),
      retentionCount: Math.max(1, Math.min(100, Number(parsed.retentionCount || 15))),
      lastRunAt: parsed.lastRunAt || null,
      nextRunAt: parsed.nextRunAt || null,
    };
  } catch {
    return { ...DEFAULT_SCHEDULE_CONFIG };
  }
}

export async function saveBackupScheduleConfig(
  db: DbClient,
  config: Partial<BackupScheduleConfig>,
  actorId: number
): Promise<BackupScheduleConfig> {
  const existing = await getBackupScheduleConfig(db);
  const intervalHours = Math.max(1, Math.min(720, Number(config.intervalHours ?? existing.intervalHours)));
  const retentionCount = Math.max(1, Math.min(100, Number(config.retentionCount ?? existing.retentionCount)));
  const enabled = config.enabled !== undefined ? Boolean(config.enabled) : existing.enabled;
  const lastRunAt = config.lastRunAt !== undefined ? config.lastRunAt : existing.lastRunAt;
  const nextRunAt = enabled
    ? new Date((lastRunAt ? new Date(lastRunAt).getTime() : Date.now()) + intervalHours * 3600 * 1000).toISOString()
    : null;

  const finalCfg: BackupScheduleConfig = {
    enabled,
    intervalHours,
    retentionCount,
    lastRunAt,
    nextRunAt,
  };

  const now = new Date().toISOString();
  const existsRow = await db.queryOne<{ key: string }>(`SELECT key FROM system_settings WHERE key = 'backup_schedule_config'`);
  if (existsRow) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'backup_schedule_config'`,
      [JSON.stringify(finalCfg), actorId, now]
    );
  } else {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
       VALUES ('backup_schedule_config', $1, 'Automated scheduled backup configuration', $2, $3)`,
      [JSON.stringify(finalCfg), actorId, now]
    );
  }

  return finalCfg;
}

export async function runScheduledBackupIfDue(db: DbClient, force = false, actorId: number | null = null, actorUsername = 'system-scheduler') {
  if (process.env.ENABLE_BACKUP?.toLowerCase() === 'false') return null;
  const cfg = await getBackupScheduleConfig(db);
  if (!force && !cfg.enabled) return null;

  const due =
    force ||
    !cfg.lastRunAt ||
    Date.now() - new Date(cfg.lastRunAt).getTime() >= cfg.intervalHours * 3600 * 1000;
  if (!due) return null;

  const created = await createSnapshotFile(
    db,
    actorId,
    actorUsername,
    'AUTOMATIC_SCHEDULED',
    force ? 'Scheduled backup executed immediately by Super Administrator' : 'Automatic scheduled OHB-PCMS database backup',
    true
  );

  // Prune old automatic backups beyond retentionCount
  const autoRows = await db.query<{ id: number; file_name: string }>(
    `SELECT id, file_name FROM backup_records WHERE backup_type = 'AUTOMATIC_SCHEDULED' ORDER BY created_at DESC, id DESC`
  );
  if (autoRows.length > cfg.retentionCount) {
    const toDelete = autoRows.slice(cfg.retentionCount);
    for (const old of toDelete) {
      const safeName = path.basename(old.file_name);
      const fullPath = path.resolve(getBackupDir(), safeName);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      await db.execute(`DELETE FROM backup_records WHERE id = $1`, [old.id]);
    }
  }

  const now = new Date().toISOString();
  const nextRunAt = cfg.enabled ? new Date(Date.now() + cfg.intervalHours * 3600 * 1000).toISOString() : null;
  const nextCfg: BackupScheduleConfig = { ...cfg, lastRunAt: now, nextRunAt };
  await db
    .execute(`UPDATE system_settings SET value_json = $1, updated_at = $2 WHERE key = 'backup_schedule_config'`, [
      JSON.stringify(nextCfg),
      now,
    ])
    .catch(() => undefined);

  await recordAuditLog(db, {
    actorUserId: actorId,
    actorUsername,
    action: 'DATABASE_AUTOMATIC_BACKUP_CREATED',
    entityType: 'backup_records',
    entityId: created.id,
    afterState: { fileName: created.fileName, checksum: created.checksum, sizeBytes: created.sizeBytes },
  });

  return created;
}

export async function getBackupHealth(db: DbClient) {
  const lastSuccess = await db.queryOne<{
    id: number;
    backup_type: string;
    file_name: string;
    size_bytes: number;
    checksum_sha256: string;
    validation_status: string | null;
    created_at: string;
  }>(
    `SELECT id, backup_type, file_name, size_bytes, checksum_sha256, validation_status, created_at
     FROM backup_records
     WHERE status = 'COMPLETED'
     ORDER BY created_at DESC, id DESC LIMIT 1`
  );

  const stats = await db.queryOne<{ total_count: number; failed_count: number; validated_count: number }>(
    `SELECT COUNT(*) AS total_count,
            SUM(CASE WHEN status <> 'COMPLETED' OR validation_status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
            SUM(CASE WHEN validation_status = 'VALIDATED' THEN 1 ELSE 0 END) AS validated_count
     FROM backup_records`
  );

  const schedule = await getBackupScheduleConfig(db);
  const migrations = await db.query<{ version: string; name: string; applied_at: string }>(
    `SELECT version, name, applied_at FROM schema_migrations ORDER BY version`
  );

  let healthStatus: 'HEALTHY' | 'WARNING' | 'CRITICAL' = 'HEALTHY';
  let healthMessage = 'Database backup archive is verified and up to date.';
  if (!lastSuccess) {
    healthStatus = 'CRITICAL';
    healthMessage = 'No completed backup snapshot exists yet. Create a manual snapshot immediately.';
  } else {
    const safeName = path.basename(lastSuccess.file_name);
    const existsOnDisk = fs.existsSync(path.resolve(getBackupDir(), safeName));
    const ageHours = (Date.now() - new Date(lastSuccess.created_at).getTime()) / 3600000;
    if (!existsOnDisk) {
      healthStatus = 'CRITICAL';
      healthMessage = `Latest backup file "${safeName}" is missing from disk.`;
    } else if (lastSuccess.validation_status === 'FAILED' || Number(stats?.failed_count || 0) > 0) {
      healthStatus = 'WARNING';
      healthMessage = 'One or more backup records failed validation or integrity checks.';
    } else if (ageHours > 168) {
      healthStatus = 'WARNING';
      healthMessage = 'Last successful backup is more than 7 days old.';
    }
  }

  return {
    healthStatus,
    healthMessage,
    lastSuccessfulBackup: lastSuccess || null,
    totalBackups: Number(stats?.total_count || 0),
    failedBackups: Number(stats?.failed_count || 0),
    validatedBackups: Number(stats?.validated_count || 0),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    dialect: db.dialect,
    migrations,
    schedule,
  };
}

let backupSchedulerHandle: ReturnType<typeof setInterval> | null = null;

export function startScheduledBackupWorker(db: DbClient): void {
  if (backupSchedulerHandle) return;
  if (process.env.ENABLE_BACKUP?.toLowerCase() === 'false') return;
  // Check every 15 minutes whether a scheduled automatic backup is due
  backupSchedulerHandle = setInterval(() => {
    void runScheduledBackupIfDue(db, false).catch((err) => {
      if (process.env.DEBUG === 'true') {
        console.error('[Backup Scheduler Error]', err);
      }
    });
  }, 15 * 60 * 1000);
  if (typeof backupSchedulerHandle.unref === 'function') {
    backupSchedulerHandle.unref();
  }
}
