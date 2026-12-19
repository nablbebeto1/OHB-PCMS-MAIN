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
  'role_permissions',
  'users',
  'user_geographical_assignments',
  'campaigns',
  'system_settings',
];

const NON_EMPTY_CORE_TABLES = new Set([
  'regions',
  'zones',
  'woredas',
  'roles',
  'permissions',
  'role_permissions',
  'users',
]);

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
  checksumMatch: boolean;
  checksumVerified: boolean | null;
  dialect: string;
  sourceDialect: string;
  schemaVersion: number;
  currentSchemaVersion: number;
  appVersion: string;
  missingRequiredTables: string[];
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

const METADATA_SCALAR_KEYS = new Set([
  'metadata',
  'tables',
  'data',
  'app',
  'appversion',
  'version',
  'schemaversion',
  'dialect',
  'checksum',
  'checksum_sha256',
  'createdat',
  'createdby',
  'exportedat',
  'timestamp',
  'note',
  'notes',
]);

export function normalizeSnapshotPayload(snapshot: unknown): {
  metadata: Partial<BackupMetadata>;
  tables: Record<string, unknown>;
} | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const raw = snapshot as Record<string, unknown>;
  const nestedDataMeta =
    raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? (raw.data as Record<string, unknown>).metadata
      : undefined;
  const rawMetaObj =
    raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? (raw.metadata as Partial<BackupMetadata>)
      : nestedDataMeta && typeof nestedDataMeta === 'object' && !Array.isArray(nestedDataMeta)
      ? (nestedDataMeta as Partial<BackupMetadata>)
      : {};

  const metadata: Partial<BackupMetadata> = {
    ...rawMetaObj,
    app: rawMetaObj.app ?? (typeof raw.app === 'string' ? raw.app : undefined),
    appVersion:
      rawMetaObj.appVersion ??
      (typeof raw.appVersion === 'string'
        ? raw.appVersion
        : typeof raw.version === 'string'
        ? raw.version
        : undefined),
    schemaVersion:
      rawMetaObj.schemaVersion ??
      (typeof raw.schemaVersion === 'number' ? raw.schemaVersion : undefined),
    dialect: rawMetaObj.dialect ?? (typeof raw.dialect === 'string' ? raw.dialect : undefined),
  };

  const tables: Record<string, unknown> = {};
  const hasWrappedContainer =
    (raw.tables && typeof raw.tables === 'object' && !Array.isArray(raw.tables)) ||
    (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data));

  const absorb = (obj: Record<string, unknown>, skipScalars: boolean) => {
    for (const [k, v] of Object.entries(obj)) {
      const normalizedKey = k.trim().toLowerCase();
      if (METADATA_SCALAR_KEYS.has(normalizedKey)) continue;
      if (skipScalars && !Array.isArray(v)) continue;
      tables[normalizedKey] = v;
    }
  };

  if (hasWrappedContainer) {
    if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
      absorb(raw.data as Record<string, unknown>, false);
    }
    if (raw.tables && typeof raw.tables === 'object' && !Array.isArray(raw.tables)) {
      absorb(raw.tables as Record<string, unknown>, false);
    }
  } else {
    absorb(raw, false);
  }

  return { metadata, tables };
}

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
      note: 'Complete OHB-PCMS backup covering operational vaccination data, surveillance, security areas, teams, vaccines, New & Old administrative structures, roles, permissions, user accounts, invitations, branding, SMTP/email configs, and system settings.',
    } satisfies BackupMetadata,
  };

  for (const tbl of SNAPSHOT_TABLES) {
    const orderSql = tbl.orderBy ? ` ORDER BY ${tbl.orderBy}` : '';
    const rows = await db.query<Record<string, unknown>>(`SELECT * FROM ${tbl.name}${orderSql}`);
    payload[tbl.name] = Array.isArray(rows) ? rows : [];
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
  const missingRequiredTables: string[] = [];
  let totalRows = 0;

  const parsed = normalizeSnapshotPayload(snapshot);
  if (!parsed) {
    return {
      valid: false,
      errors: ['Backup archive root must be a valid JSON object.'],
      warnings: [],
      metadata: {},
      checksumMatch: false,
      checksumVerified: null,
      dialect: db.dialect,
      sourceDialect: 'unknown',
      schemaVersion: 0,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
      appVersion: BACKUP_APP_VERSION,
      missingRequiredTables: [...REQUIRED_CORE_TABLES],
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

  const { metadata: meta, tables: record } = parsed;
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
      missingRequiredTables.push(reqTable);
      errors.push(`Missing required table dataset "${reqTable}" in backup archive.`);
    } else if (NON_EMPTY_CORE_TABLES.has(reqTable) && val.length === 0) {
      errors.push(`Core reference table "${reqTable}" is empty in backup archive.`);
    }
  }

  const validDatasetRows = new Map<string, Array<Record<string, unknown>>>();
  for (const [key, val] of Object.entries(record)) {
    if (!Array.isArray(val)) {
      errors.push(`Corrupted dataset format for table "${key}": expected array of rows.`);
      continue;
    }
    const invalidRow = val.some((row) => !row || typeof row !== 'object' || Array.isArray(row));
    if (invalidRow) {
      errors.push(`Corrupted row entry detected inside table "${key}".`);
      continue;
    }
    const typedRows = val as Array<Record<string, unknown>>;
    validDatasetRows.set(key, typedRows);
    tableCounts[key] = typedRows.length;
    totalRows += typedRows.length;
  }

  // Referential & schema integrity verification inside the archive
  const regions = validDatasetRows.get('regions') || [];
  const zones = validDatasetRows.get('zones') || [];
  const woredas = validDatasetRows.get('woredas') || [];
  const roles = validDatasetRows.get('roles') || [];
  const permissions = validDatasetRows.get('permissions') || [];
  const rolePermissions = validDatasetRows.get('role_permissions') || [];
  const users = validDatasetRows.get('users') || [];
  const geoAssignments = validDatasetRows.get('user_geographical_assignments') || [];
  const campaigns = validDatasetRows.get('campaigns') || [];
  const adminStructures = validDatasetRows.get('administrative_structures');
  const adminUnits = validDatasetRows.get('administrative_structure_units');
  const adminMappings = validDatasetRows.get('administrative_unit_mappings');

  const regionIds = new Set(regions.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0));
  const zoneIds = new Set(zones.map((z) => Number(z.id)).filter((n) => Number.isFinite(n) && n > 0));
  const woredaIds = new Set(woredas.map((w) => Number(w.id)).filter((n) => Number.isFinite(n) && n > 0));
  const roleIds = new Set<number>();
  const superAdminRoleIds = new Set<number>();
  for (const r of roles) {
    const rid = Number(r.id);
    if (!Number.isFinite(rid) || rid <= 0 || !r.code || !r.name) {
      errors.push('Invalid role row detected in "roles" dataset (missing id, code, or name).');
      continue;
    }
    roleIds.add(rid);
    if (String(r.code).toUpperCase() === 'SUPER_ADMIN') {
      superAdminRoleIds.add(rid);
    }
  }
  if (roles.length > 0 && superAdminRoleIds.size === 0) {
    errors.push('Backup archive "roles" dataset must include the SUPER_ADMIN role.');
  }

  const permIds = new Set<number>();
  for (const p of permissions) {
    const pid = Number(p.id);
    if (!Number.isFinite(pid) || pid <= 0 || !p.code) {
      errors.push('Invalid permission row detected in "permissions" dataset (missing id or code).');
      continue;
    }
    permIds.add(pid);
  }

  for (const rp of rolePermissions) {
    const rid = Number(rp.role_id);
    const pid = Number(rp.permission_id);
    if (!roleIds.has(rid) || !permIds.has(pid)) {
      errors.push(`Broken role_permissions link in backup archive (role_id=${rp.role_id}, permission_id=${rp.permission_id}).`);
      break;
    }
  }

  const userIds = new Set<number>();
  let activeSuperAdminCount = 0;
  for (const u of users) {
    const uid = Number(u.id);
    const rid = Number(u.role_id);
    if (!Number.isFinite(uid) || uid <= 0 || !u.username || !u.password_hash) {
      errors.push(`Invalid user record in "users" dataset (id=${u.id}, username=${u.username}).`);
      break;
    }
    if (!roleIds.has(rid)) {
      errors.push(`User "${u.username}" references missing role_id=${u.role_id} in backup archive.`);
      break;
    }
    userIds.add(uid);
    const isActive = u.is_active === true || Number(u.is_active) === 1;
    if (isActive && superAdminRoleIds.has(rid)) {
      activeSuperAdminCount++;
    }
  }
  if (users.length > 0 && activeSuperAdminCount === 0) {
    errors.push('Backup archive "users" dataset must contain at least one active SUPER_ADMIN account.');
  }

  for (const ga of geoAssignments) {
    const uid = Number(ga.user_id);
    if (!userIds.has(uid)) {
      errors.push(`Orphaned user_geographical_assignments row references missing user_id=${ga.user_id}.`);
      break;
    }
    if (ga.region_id != null && !regionIds.has(Number(ga.region_id))) {
      errors.push(`user_geographical_assignments references missing region_id=${ga.region_id}.`);
      break;
    }
    if (ga.zone_id != null && !zoneIds.has(Number(ga.zone_id))) {
      errors.push(`user_geographical_assignments references missing zone_id=${ga.zone_id}.`);
      break;
    }
    if (ga.woreda_id != null && !woredaIds.has(Number(ga.woreda_id))) {
      errors.push(`user_geographical_assignments references missing woreda_id=${ga.woreda_id}.`);
      break;
    }
  }

  for (const z of zones) {
    if (!regionIds.has(Number(z.region_id))) {
      errors.push(`Zone "${z.name || z.id}" references missing region_id=${z.region_id}.`);
      break;
    }
  }

  for (const w of woredas) {
    if (!zoneIds.has(Number(w.zone_id))) {
      errors.push(`Woreda "${w.name || w.id}" references missing zone_id=${w.zone_id}.`);
      break;
    }
  }

  for (const c of campaigns) {
    if (!Number.isFinite(Number(c.id)) || !c.code || c.campaign_year == null || c.round_number == null) {
      errors.push('Invalid campaign record in "campaigns" dataset.');
      break;
    }
  }

  if (adminStructures && adminUnits) {
    const structIds = new Set(adminStructures.map((s) => Number(s.id)).filter((n) => Number.isFinite(n) && n > 0));
    const unitIds = new Set<number>();
    for (const u of adminUnits) {
      const uid = Number(u.id);
      if (!structIds.has(Number(u.structure_id))) {
        errors.push(`administrative_structure_units row references missing structure_id=${u.structure_id}.`);
        break;
      }
      if (Number.isFinite(uid) && uid > 0) unitIds.add(uid);
    }
    if (adminMappings) {
      for (const m of adminMappings) {
        if (!unitIds.has(Number(m.new_unit_id))) {
          errors.push(`administrative_unit_mappings row references missing new_unit_id=${m.new_unit_id}.`);
          break;
        }
        if (m.old_woreda_id != null && !woredaIds.has(Number(m.old_woreda_id))) {
          errors.push(`administrative_unit_mappings row references missing old_woreda_id=${m.old_woreda_id}.`);
          break;
        }
      }
    }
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
    checksumMatch: checksumVerified !== false,
    checksumVerified,
    dialect: db.dialect,
    sourceDialect,
    schemaVersion: sourceSchemaVersion,
    currentSchemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion: String(meta.appVersion || BACKUP_APP_VERSION),
    missingRequiredTables,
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
  const payloadText = JSON.stringify(snapshot, null, 2);
  fs.writeFileSync(filePath, payloadText, 'utf8');
  const checksum = crypto.createHash('sha256').update(payloadText).digest('hex');
  const sizeBytes = Buffer.byteLength(payloadText, 'utf8');

  // Immediately read back and verify checksum + required datasets before recording as COMPLETED
  let validation: BackupValidationReport;
  try {
    const writtenRaw = fs.readFileSync(filePath, 'utf8');
    const diskChecksum = crypto.createHash('sha256').update(writtenRaw).digest('hex');
    const diskParsed = JSON.parse(writtenRaw);
    validation = validateBackupPayload(db, diskParsed, {
      expectedChecksum: checksum,
      actualChecksum: diskChecksum,
    });
  } catch (err) {
    validation = {
      ...validateBackupPayload(db, null),
      errors: [err instanceof Error ? err.message : 'Failed to verify written backup file on disk.'],
    };
  }

  const now = new Date().toISOString();
  if (!validation.valid) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    await db
      .execute(
        `INSERT INTO backup_records (
          backup_type, file_name, checksum_sha256, size_bytes, status, db_dialect,
          schema_version, app_version, validation_status, last_validated_at, validation_summary_json,
          is_automatic, triggered_by, notes
        ) VALUES ($1, $2, $3, $4, 'FAILED', $5, $6, $7, 'FAILED', $8, $9, $10, $11, $12)`,
        [
          backupType,
          path.basename(fileName),
          checksum,
          sizeBytes,
          db.dialect,
          CURRENT_SCHEMA_VERSION,
          BACKUP_APP_VERSION,
          now,
          JSON.stringify({
            totalRows: validation.totalRows,
            tablesCount: Object.keys(validation.tableCounts).length,
            errors: validation.errors,
            warnings: validation.warnings,
          }),
          isAutomatic ? 1 : 0,
          actorId,
          `Backup validation failed: ${validation.errors.join(' ')}`,
        ]
      )
      .catch(() => undefined);

    throw new Error(`Backup archive failed integrity verification: ${validation.errors.join(' ')}`);
  }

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
      validation.warnings.length > 0 ? 'WARNINGS' : 'VALIDATED',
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
  'audit_logs',
  'email_delivery_logs',
  'notifications',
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
  'system_settings',
];

// Strict FK-safe insert order (parent -> child) after RBAC & users are restored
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
  'triggered_by_user_id',
];

const NOT_NULL_USER_REF_COLUMNS = new Set(['recipient_user_id']);

async function getExistingTableColumns(tx: DbClient, tableName: string): Promise<Set<string>> {
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) return new Set();
  if (tx.dialect === 'sqlite') {
    const cols = await tx.query<{ name: string }>(`PRAGMA table_info(${tableName})`);
    return new Set(cols.map((c) => c.name));
  }
  const cols = await tx.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [tableName]
  );
  return new Set(cols.map((c) => c.column_name));
}

async function insertRowsSanitized(
  tx: DbClient,
  tableName: string,
  rows: Array<Record<string, unknown>>,
  validUserIds: Set<number>,
  fallbackActorId: number
): Promise<number> {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const existingCols = await getExistingTableColumns(tx, tableName);
  if (existingCols.size === 0) return 0;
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

    const keys = Object.keys(row).filter(
      (k) => /^[a-zA-Z0-9_]+$/.test(k) && existingCols.has(k) && row[k] !== undefined
    );
    if (keys.length === 0) continue;
    const colsSql = keys.join(', ');
    const placeholders = keys.map((_, idx) => `$${idx + 1}`).join(', ');
    const values = keys.map((k) => row[k]);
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
  const normalized = normalizeSnapshotPayload(snapshot);
  const src = normalized ? normalized.tables : snapshot;
  let tablesRestored = 0;
  let rowsRestored = 0;

  await db.transaction(async (tx) => {
    const existingAssignments = await tx.query<Record<string, unknown>>(`SELECT * FROM user_geographical_assignments`);
    const existingActorRow = await tx.queryOne<Record<string, unknown>>(`SELECT * FROM users WHERE id = $1`, [actorId]);
    const activeSessions = await tx.query<Record<string, unknown>>(
      `SELECT * FROM user_sessions WHERE revoked_at IS NULL`
    );

    // 1. Delete child and operational tables in strict FK order
    for (const tbl of RESTORE_DELETE_ORDER) {
      if (Array.isArray(src[tbl])) {
        await tx.execute(`DELETE FROM ${tbl}`);
      } else if (tbl === 'user_geographical_assignments' && Array.isArray(src.woredas)) {
        await tx.execute(`DELETE FROM user_geographical_assignments`);
      }
    }

    // 2. Restore complete RBAC (roles -> permissions -> role_permissions) & users while preserving session continuity
    const hasFullRbacDataset =
      Array.isArray(src.roles) &&
      Array.isArray(src.permissions) &&
      Array.isArray(src.role_permissions) &&
      Array.isArray(src.users);

    if (hasFullRbacDataset) {
      await tx.execute(`DELETE FROM users`);
      await tx.execute(`DELETE FROM role_permissions`);
      await tx.execute(`DELETE FROM permissions`);
      await tx.execute(`DELETE FROM roles`);

      const emptyUsersSet = new Set<number>();
      rowsRestored += await insertRowsSanitized(
        tx,
        'roles',
        src.roles as Array<Record<string, unknown>>,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;

      rowsRestored += await insertRowsSanitized(
        tx,
        'permissions',
        src.permissions as Array<Record<string, unknown>>,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;

      rowsRestored += await insertRowsSanitized(
        tx,
        'role_permissions',
        src.role_permissions as Array<Record<string, unknown>>,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;

      const snapshotUsers = (src.users as Array<Record<string, unknown>>).map((u) => ({
        ...u,
        invitation_status: u.invitation_status || 'ACTIVATED',
      }));
      rowsRestored += await insertRowsSanitized(tx, 'users', snapshotUsers, emptyUsersSet, actorId);
      tablesRestored++;

      // Guarantee executing actor still exists with an active SUPER_ADMIN role so current session isn't locked out
      const restoredActor = await tx.queryOne<{ id: number }>(`SELECT id FROM users WHERE id = $1`, [actorId]);
      if (!restoredActor && existingActorRow) {
        const superRole = await tx.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN'`);
        const emailExists = await tx.queryOne<{ id: number }>(`SELECT id FROM users WHERE LOWER(email) = LOWER($1)`, [
          String(existingActorRow.email || ''),
        ]);
        const unameExists = await tx.queryOne<{ id: number }>(
          `SELECT id FROM users WHERE LOWER(username) = LOWER($1)`,
          [String(existingActorRow.username || '')]
        );
        if (superRole && !emailExists && !unameExists) {
          await insertRowsSanitized(
            tx,
            'users',
            [
              {
                ...existingActorRow,
                role_id: superRole.id,
                is_active: 1,
                invitation_status: existingActorRow.invitation_status || 'ACTIVATED',
              },
            ],
            emptyUsersSet,
            actorId
          );
        }
      }

      const restoredUserIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM users`)).map((u) => Number(u.id)));
      for (const sess of activeSessions) {
        if (restoredUserIds.has(Number(sess.user_id))) {
          await insertRowsSanitized(tx, 'user_sessions', [sess], restoredUserIds, actorId);
        }
      }
    } else if (Array.isArray(src.users)) {
      const currentUsers = await tx.query<{ id: number; username: string; email: string }>(
        `SELECT id, username, email FROM users`
      );
      const existingById = new Set(currentUsers.map((u) => Number(u.id)));
      const existingByName = new Set(currentUsers.map((u) => u.username.toLowerCase()));
      const existingByEmail = new Set(currentUsers.map((u) => u.email.toLowerCase()));

      for (const u of src.users as Array<Record<string, unknown>>) {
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
      tablesRestored++;
    }

    const validUserIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM users`)).map((u) => Number(u.id)));
    const effectiveFallbackActorId = validUserIds.has(actorId)
      ? actorId
      : (Array.from(validUserIds)[0] ?? actorId);

    // 3. Insert core settings, geography, structures, campaigns, and operational datasets
    for (const tbl of RESTORE_INSERT_ORDER) {
      const rows = src[tbl];
      if (Array.isArray(rows)) {
        const count = await insertRowsSanitized(
          tx,
          tbl,
          rows as Array<Record<string, unknown>>,
          validUserIds,
          effectiveFallbackActorId
        );
        tablesRestored++;
        rowsRestored += count;
      }
    }

    // 4. Restore geographical assignments for all valid users + preserved assignments whose geography still exists
    const validRegionIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM regions`)).map((r) => Number(r.id)));
    const validZoneIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM zones`)).map((z) => Number(z.id)));
    const validWoredaIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM woredas`)).map((w) => Number(w.id)));
    const validSettlementIds = new Set((await tx.query<{ id: number }>(`SELECT id FROM settlements`)).map((s) => Number(s.id)));

    const assignSource = Array.isArray(src.user_geographical_assignments)
      ? (src.user_geographical_assignments as Array<Record<string, unknown>>)
      : existingAssignments;

    const assignedUsersFromSource = new Set<number>();
    for (const ga of assignSource) {
      const uid = Number(ga.user_id);
      if (!validUserIds.has(uid)) continue;
      if (ga.region_id != null && !validRegionIds.has(Number(ga.region_id))) continue;
      if (ga.zone_id != null && !validZoneIds.has(Number(ga.zone_id))) continue;
      if (ga.woreda_id != null && !validWoredaIds.has(Number(ga.woreda_id))) continue;
      if (ga.settlement_id != null && !validSettlementIds.has(Number(ga.settlement_id))) continue;
      await insertRowsSanitized(tx, 'user_geographical_assignments', [ga], validUserIds, effectiveFallbackActorId);
      assignedUsersFromSource.add(uid);
      rowsRestored++;
    }
    if (Array.isArray(src.user_geographical_assignments)) {
      tablesRestored++;
    }

    // Ensure preserved active Super Admin always retains NATIONAL assignment if not already in assignSource
    for (const preserved of existingAssignments) {
      const uid = Number(preserved.user_id);
      if (validUserIds.has(uid) && !assignedUsersFromSource.has(uid)) {
        if (preserved.scope_level === 'NATIONAL') {
          await insertRowsSanitized(
            tx,
            'user_geographical_assignments',
            [{ ...preserved, id: undefined }],
            validUserIds,
            effectiveFallbackActorId
          );
        }
      }
    }

    if (Array.isArray(src.user_invitations)) {
      const filteredInv = (src.user_invitations as Array<Record<string, unknown>>).filter((inv) =>
        validUserIds.has(Number(inv.user_id))
      );
      rowsRestored += await insertRowsSanitized(
        tx,
        'user_invitations',
        filteredInv,
        validUserIds,
        effectiveFallbackActorId
      );
      tablesRestored++;
    }

    for (const postTbl of ['branding_history', 'notifications', 'audit_logs', 'email_delivery_logs'] as const) {
      if (Array.isArray(src[postTbl])) {
        rowsRestored += await insertRowsSanitized(
          tx,
          postTbl,
          src[postTbl] as Array<Record<string, unknown>>,
          validUserIds,
          effectiveFallbackActorId
        );
        tablesRestored++;
      }
    }

    if (options?.simulateFailure) {
      throw new Error('Simulated restore transaction failure for rollback verification.');
    }

    if (tx.dialect === 'postgres') {
      const seqTables = [
        ...RESTORE_INSERT_ORDER,
        'roles',
        'permissions',
        'users',
        'user_sessions',
        'user_geographical_assignments',
        'user_invitations',
        'branding_history',
        'notifications',
        'audit_logs',
        'email_delivery_logs',
      ];
      for (const tbl of seqTables) {
        if (['system_settings', 'email_notification_settings', 'email_templates', 'schema_migrations', 'role_permissions'].includes(tbl)) continue;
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
  const permsCnt = await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM permissions`);
  const rolePermsCnt = await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM role_permissions`);
  const superAdminCnt = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN' AND u.is_active = 1`
  );
  const orphanUsersCnt = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE r.id IS NULL`
  );

  if (Number(regionsCnt?.cnt || 0) === 0) details.push('Post-restore check failed: regions table is empty.');
  if (Number(rolesCnt?.cnt || 0) === 0) details.push('Post-restore check failed: roles table is empty.');
  if (Number(permsCnt?.cnt || 0) === 0) details.push('Post-restore check failed: permissions table is empty.');
  if (Number(rolePermsCnt?.cnt || 0) === 0) details.push('Post-restore check failed: role_permissions table is empty.');
  if (Number(superAdminCnt?.cnt || 0) === 0) details.push('Post-restore check failed: no active SUPER_ADMIN user exists.');
  if (Number(orphanUsersCnt?.cnt || 0) > 0) details.push('Post-restore check failed: orphaned user role references detected.');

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
  // Step 1: Validate backup archive & schema/dialect/FK compatibility before modifying DB
  const validation = validateBackupPayload(db, snapshot, {
    expectedChecksum: options.expectedChecksum,
    actualChecksum: options.actualChecksum,
  });
  if (!validation.valid) {
    throw new Error(`Backup validation failed: ${validation.errors.join(' ')}`);
  }

  // Step 2: Create automatic pre-restore safety backup
  const preBackup = await createSnapshotFile(
    db,
    options.actorId,
    options.actorUsername,
    'PRE_RESTORE_SAFETY',
    'Automatic pre-restore safety snapshot before database restoration'
  );

  try {
    // Step 3: Transactional restore
    const outcome = await executeRestoreTransaction(db, snapshot, options.actorId, {
      simulateFailure: options.simulateFailure,
    });

    // Step 4: Post-restore integrity & constraint verification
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

    // Step 5: Automatic rollback / recovery from pre-restore safety snapshot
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

/**
 * Scans BACKUP_DIR safely for valid JSON snapshot files missing from backup_records
 * so backup history stays synchronized with disk archives after restarts/migrations.
 */
export async function reconcileDiskBackups(db: DbClient): Promise<number> {
  const backupDir = path.resolve(getBackupDir());
  if (!fs.existsSync(backupDir)) return 0;

  const existingRows = await db.query<{ file_name: string }>(`SELECT file_name FROM backup_records`);
  const knownFiles = new Set(existingRows.map((r) => path.basename(String(r.file_name || ''))));

  let registered = 0;
  const entries = fs.readdirSync(backupDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const safeName = path.basename(entry.name);
    if (!safeName.toLowerCase().endsWith('.json')) continue;
    if (safeName.startsWith('.')) continue;
    if (knownFiles.has(safeName)) continue;

    const fullPath = path.resolve(backupDir, safeName);
    if (!fullPath.startsWith(backupDir + path.sep)) continue;

    try {
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      const checksum = crypto.createHash('sha256').update(raw).digest('hex');
      const report = validateBackupPayload(db, parsed, { actualChecksum: checksum });
      const createdAt = stat.mtime.toISOString();
      const backupType = safeName.includes('PRE_RESET')
        ? 'PRE_RESET_SAFETY'
        : safeName.includes('PRE_RESTORE')
        ? 'PRE_RESTORE_SAFETY'
        : safeName.includes('PRE_EXCEL')
        ? 'PRE_EXCEL_IMPORT'
        : safeName.includes('AUTO')
        ? 'AUTOMATIC_SCHEDULED'
        : 'DISCOVERED_ARCHIVE';
      const valStatus = report.valid ? (report.warnings.length > 0 ? 'WARNINGS' : 'VALIDATED') : 'FAILED';

      const isAuto = backupType.startsWith('PRE_') || backupType === 'AUTOMATIC_SCHEDULED' ? 1 : 0;
      const meta = (parsed && typeof parsed === 'object' && 'metadata' in (parsed as Record<string, unknown>))
        ? ((parsed as Record<string, unknown>).metadata as Record<string, unknown> | undefined)
        : undefined;
      const schemaVer = Number(meta?.schemaVersion || 3);
      const appVer = String(meta?.appVersion || '2.0.0');

      await db.execute(
        `INSERT INTO backup_records (
          backup_type, file_name, checksum_sha256, size_bytes, status, db_dialect,
          schema_version, app_version, validation_status, last_validated_at,
          validation_summary_json, is_automatic, notes, created_at
        ) VALUES ($1, $2, $3, $4, 'COMPLETED', $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          backupType,
          safeName,
          checksum,
          stat.size,
          db.dialect,
          Number.isFinite(schemaVer) && schemaVer > 0 ? Math.trunc(schemaVer) : 3,
          appVer,
          valStatus,
          new Date().toISOString(),
          JSON.stringify({
            totalRows: report.totalRows,
            tablesCount: Object.keys(report.tableCounts).length,
            errors: report.errors,
            warnings: report.warnings,
          }),
          isAuto,
          'Reconciled automatically from existing backup archive on server storage',
          createdAt,
        ]
      );
      knownFiles.add(safeName);
      registered++;
    } catch (err) {
      console.warn(`[OHB-PCMS Backup Reconcile] Skipped ${safeName}:`, err instanceof Error ? err.message : err);
    }
  }
  return registered;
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
