// server.ts
import "dotenv/config";
import express15 from "express";
import path11 from "node:path";
import { createServer as createViteServer } from "vite";

// server/db/client.ts
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
var { Pool } = pg;
function normalizeParam(val) {
  if (val === void 0) return null;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (val instanceof Date) return val.toISOString();
  return val;
}
function translatePgToSqlite(sql, params = []) {
  const bound = [];
  const translatedSql = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    const idx = Number(numStr) - 1;
    bound.push(normalizeParam(params[idx]));
    return "?";
  });
  return { sql: translatedSql, params: bound };
}
var SqliteDbClient = class {
  constructor(dbPath) {
    this.dialect = "sqlite";
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
  }
  async query(sql, params = []) {
    const { sql: s, params: p } = translatePgToSqlite(sql, params);
    const stmt = this.db.prepare(s);
    return stmt.all(...p);
  }
  async queryOne(sql, params = []) {
    const rows = await this.query(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }
  async execute(sql, params = []) {
    const { sql: s, params: p } = translatePgToSqlite(sql, params);
    const stmt = this.db.prepare(s);
    const info = stmt.run(...p);
    return {
      lastInsertRowid: Number(info.lastInsertRowid),
      rowCount: Number(info.changes)
    };
  }
  async insertReturningId(sql, params = []) {
    const cleanedSql = sql.replace(/\s+RETURNING\s+id\s*;?\s*$/i, "");
    const res = await this.execute(cleanedSql, params);
    return Number(res.lastInsertRowid || 0);
  }
  async execRaw(sql) {
    this.db.exec(sql);
  }
  async transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = await fn(this);
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }
  async close() {
    this.db.close();
  }
};
var PostgresDbClient = class _PostgresDbClient {
  constructor(pool, client) {
    this.dialect = "postgres";
    this.pool = pool;
    this.client = client;
  }
  get runner() {
    return this.client ?? this.pool;
  }
  async query(sql, params = []) {
    const res = await this.runner.query(sql, params);
    return res.rows;
  }
  async queryOne(sql, params = []) {
    const rows = await this.query(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }
  async execute(sql, params = []) {
    const res = await this.runner.query(sql, params);
    return { rowCount: res.rowCount ?? 0 };
  }
  async insertReturningId(sql, params = []) {
    const hasReturning = /\bRETURNING\b/i.test(sql);
    const finalSql = hasReturning ? sql : `${sql.replace(/;\s*$/, "")} RETURNING id`;
    const res = await this.runner.query(finalSql, params);
    return Number(res.rows[0]?.id ?? 0);
  }
  async execRaw(sql) {
    await this.runner.query(sql);
  }
  async transaction(fn) {
    if (this.client) {
      return fn(this);
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const txClient = new _PostgresDbClient(this.pool, client);
      const result = await fn(txClient);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  async close() {
    if (!this.client) {
      await this.pool.end();
    }
  }
};
var singletonDb = null;
function normalizePostgresUrl(rawUrl) {
  return rawUrl.trim().replace(/^postgresql\+(psycopg2?|asyncpg):\/\//i, "postgresql://").replace(/^postgres\+(psycopg2?|asyncpg):\/\//i, "postgresql://");
}
function isPlaceholderDatabaseConfig(rawUrl) {
  const combined = `${rawUrl || ""} ${process.env.PGPASSWORD || ""}`;
  if (/CHANGE_ME|REPLACE_WITH|YOUR_PASSWORD/i.test(combined)) return true;
  if (rawUrl) {
    try {
      const parsed = new URL(normalizePostgresUrl(rawUrl));
      if (!parsed.password) return true;
    } catch {
      return true;
    }
  }
  return false;
}
function getDataDir() {
  return process.env.DATA_DIR ? path.resolve(process.cwd(), process.env.DATA_DIR) : path.resolve(process.cwd(), "data");
}
function getBackupDir() {
  return process.env.BACKUP_DIR ? path.resolve(process.cwd(), process.env.BACKUP_DIR) : path.resolve(process.cwd(), "backups");
}
function resolveSqliteDbPath() {
  return process.env.SQLITE_DB_PATH ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH) : path.join(getDataDir(), "ohb_pcms.db");
}
async function initDb() {
  if (singletonDb) return singletonDb;
  const rawUrl = process.env.DATABASE_URL?.trim();
  const hasPgEnv = Boolean(rawUrl || process.env.PGHOST);
  if (hasPgEnv) {
    const isProduction = process.env.APP_ENV === "production" || process.env.NODE_ENV === "production";
    if (isPlaceholderDatabaseConfig(rawUrl)) {
      console.log(
        `[OHB-PCMS DB] Using embedded local SQL store (${resolveSqliteDbPath()}) while DATABASE_URL uses placeholder credentials.`
      );
    } else {
      const pool = rawUrl ? new Pool({ connectionString: normalizePostgresUrl(rawUrl), connectionTimeoutMillis: 2500 }) : new Pool({
        host: process.env.PGHOST,
        port: Number(process.env.PGPORT || 5432),
        database: process.env.PGDATABASE || "ohb_pcms",
        user: process.env.PGUSER || "ohb_user",
        password: process.env.PGPASSWORD,
        connectionTimeoutMillis: 2500
      });
      try {
        await pool.query("SELECT 1");
        singletonDb = new PostgresDbClient(pool);
        return singletonDb;
      } catch (err) {
        await pool.end().catch(() => void 0);
        const msg = err instanceof Error ? err.message : "connection failed";
        if (isProduction && process.env.ALLOW_SQLITE_FALLBACK !== "true") {
          throw new Error(
            `[OHB-PCMS DB] Production PostgreSQL connection failed (${msg}). Refusing silent SQLite fallback to prevent split-brain data divergence. Set ALLOW_SQLITE_FALLBACK=true only for intentional standalone SQLite operation.`
          );
        }
        console.warn(
          `[OHB-PCMS DB] PostgreSQL unavailable (${msg}); using embedded local SQL store (${resolveSqliteDbPath()}).`
        );
      }
    }
  }
  singletonDb = new SqliteDbClient(resolveSqliteDbPath());
  return singletonDb;
}

// server/db/schema.ts
var SQLITE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS regions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  region_id INTEGER NOT NULL REFERENCES regions(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  zone_type TEXT NOT NULL DEFAULT 'ZONE',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (region_id, name)
);

CREATE TABLE IF NOT EXISTS woredas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL REFERENCES zones(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  display_order INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (zone_id, name)
);

CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  kebele_name TEXT,
  latitude REAL,
  longitude REAL,
  coords_verified INTEGER NOT NULL DEFAULT 0,
  is_security_affected INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (woreda_id, name)
);

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  is_read_only INTEGER NOT NULL DEFAULT 0,
  is_system_role INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  resource TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone_number TEXT,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  invitation_status TEXT NOT NULL DEFAULT 'ACTIVATED',
  activated_at TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  username TEXT NOT NULL,
  role_code TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','ACTIVATED','EXPIRED','REVOKED','FAILED')),
  expires_at TEXT NOT NULL,
  sent_at TEXT,
  activated_at TEXT,
  revoked_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_geographical_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_level TEXT NOT NULL CHECK (scope_level IN ('NATIONAL','REGION','ZONE','WOREDA','SETTLEMENT')),
  region_id INTEGER REFERENCES regions(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES zones(id) ON DELETE CASCADE,
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE CASCADE,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE CASCADE,
  is_primary INTEGER NOT NULL DEFAULT 1,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  jti TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaign_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')),
  is_active INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  campaign_year INTEGER NOT NULL,
  campaign_year_id INTEGER REFERENCES campaign_years(id) ON DELETE RESTRICT,
  round_number INTEGER NOT NULL,
  round_label TEXT,
  vaccines_used_json TEXT NOT NULL DEFAULT '["nOPV2","bOPV"]',
  nopv2_doses_per_vial INTEGER NOT NULL DEFAULT 50,
  bopv_doses_per_vial INTEGER NOT NULL DEFAULT 20,
  total_days INTEGER NOT NULL DEFAULT 6,
  target_divisor_days INTEGER NOT NULL DEFAULT 4,
  include_60_120m_in_total INTEGER NOT NULL DEFAULT 0,
  include_lost_in_wastage INTEGER NOT NULL DEFAULT 0,
  wastage_alert_threshold_pct REAL NOT NULL DEFAULT 15.0,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaign_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_year_id INTEGER NOT NULL REFERENCES campaign_years(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL CHECK (round_number IN (1, 2)),
  campaign_id INTEGER NOT NULL UNIQUE REFERENCES campaigns(id) ON DELETE CASCADE,
  round_label TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PLANNED','ACTIVE','COMPLETED','ARCHIVED')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (campaign_year_id, round_number)
);

CREATE TABLE IF NOT EXISTS campaign_days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  day_number INTEGER NOT NULL,
  day_label TEXT NOT NULL,
  campaign_date TEXT NOT NULL,
  day_type TEXT NOT NULL DEFAULT 'REGULAR' CHECK (day_type IN ('REGULAR','MOP_UP')),
  is_locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (campaign_id, day_number),
  UNIQUE (campaign_id, campaign_date)
);

CREATE TABLE IF NOT EXISTS campaign_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
  total_planned_target INTEGER NOT NULL DEFAULT 0 CHECK (total_planned_target >= 0),
  target_0_11m INTEGER,
  target_12_59m INTEGER,
  target_60_120m INTEGER,
  daily_target_override REAL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  file_name TEXT NOT NULL,
  file_checksum_sha256 TEXT NOT NULL,
  import_type TEXT NOT NULL DEFAULT 'CAMPAIGN_WORKBOOK',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VALIDATED','IMPORTED','FAILED','PARTIAL','ROLLED_BACK')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  validation_summary_json TEXT NOT NULL DEFAULT '{}',
  mapping_json TEXT NOT NULL DEFAULT '{}',
  rolled_back_at TEXT,
  rolled_back_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS daily_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
  report_scope TEXT NOT NULL DEFAULT 'WOREDA' CHECK (report_scope IN ('WOREDA','SETTLEMENT_SECURITY')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','UNDER_REVIEW','APPROVED','RETURNED')),
  version_number INTEGER NOT NULL DEFAULT 1,
  is_locked INTEGER NOT NULL DEFAULT 0,
  rejection_reason TEXT,
  remarks TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (approved_by IS NULL OR submitted_by IS NULL OR approved_by <> submitted_by)
);

CREATE TABLE IF NOT EXISTS vaccination_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
  age_0_11m_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_0_11m_vaccinated_before >= 0),
  age_0_11m_not_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_0_11m_not_vaccinated_before >= 0),
  age_12_59m_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_12_59m_vaccinated_before >= 0),
  age_12_59m_not_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_12_59m_not_vaccinated_before >= 0),
  age_60_120m_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_60_120m_vaccinated_before >= 0),
  age_60_120m_not_vaccinated_before INTEGER NOT NULL DEFAULT 0 CHECK (age_60_120m_not_vaccinated_before >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS vaccine_inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  vaccine_type TEXT NOT NULL CHECK (vaccine_type IN ('nOPV2','bOPV','IPV','OTHER')),
  doses_per_vial INTEGER NOT NULL CHECK (doses_per_vial > 0),
  vials_opening INTEGER NOT NULL DEFAULT 0 CHECK (vials_opening >= 0),
  vials_received INTEGER NOT NULL DEFAULT 0 CHECK (vials_received >= 0),
  vials_distributed INTEGER NOT NULL DEFAULT 0 CHECK (vials_distributed >= 0),
  vials_used INTEGER NOT NULL DEFAULT 0 CHECK (vials_used >= 0),
  vials_partially_used INTEGER NOT NULL DEFAULT 0 CHECK (vials_partially_used >= 0),
  vials_returned_unused_good INTEGER NOT NULL DEFAULT 0 CHECK (vials_returned_unused_good >= 0),
  vials_broken INTEGER NOT NULL DEFAULT 0 CHECK (vials_broken >= 0),
  vials_returned_bad_vvm INTEGER NOT NULL DEFAULT 0 CHECK (vials_returned_bad_vvm >= 0),
  vials_lost INTEGER NOT NULL DEFAULT 0 CHECK (vials_lost >= 0),
  vials_closing INTEGER NOT NULL DEFAULT 0,
  computed_wastage_rate_pct REAL,
  discrepancy_flag INTEGER NOT NULL DEFAULT 0,
  discrepancy_note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (daily_report_id, vaccine_type)
);

CREATE TABLE IF NOT EXISTS vaccine_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  vaccine_type TEXT NOT NULL CHECK (vaccine_type IN ('nOPV2','bOPV','IPV','OTHER')),
  txn_type TEXT NOT NULL CHECK (txn_type IN ('OPENING_BALANCE','RECEIVED','DISTRIBUTED','USED','PARTIALLY_USED','RETURNED_GOOD','BROKEN','DAMAGED_VVM','LOST','ADJUSTMENT')),
  vials_delta INTEGER NOT NULL,
  batch_number TEXT,
  expiry_date TEXT,
  vvm_stage INTEGER CHECK (vvm_stage IS NULL OR (vvm_stage BETWEEN 1 AND 4)),
  reference_note TEXT,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS surveillance_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('AFP','AEFI')),
  alert_count INTEGER NOT NULL DEFAULT 0 CHECK (alert_count >= 0),
  reporting_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','UNDER_INVESTIGATION','VERIFIED','DISCARDED','CLOSED')),
  follow_up_notes TEXT,
  responsible_officer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  responsible_officer_name TEXT,
  sensitive_case_details_json TEXT NOT NULL DEFAULT '{}',
  remarks TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS security_affected_areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER NOT NULL REFERENCES settlements(id) ON DELETE RESTRICT,
  source_sn INTEGER,
  security_classification TEXT NOT NULL DEFAULT 'CONFLICT_AFFECTED',
  accessibility_status TEXT NOT NULL DEFAULT 'UNDER_ASSESSMENT' CHECK (accessibility_status IN ('ACCESSIBLE','PARTIALLY_ACCESSIBLE','INACCESSIBLE','ACCESS_RESTORED','UNDER_ASSESSMENT')),
  unreached_population INTEGER NOT NULL DEFAULT 0 CHECK (unreached_population >= 0),
  sub_zone_note TEXT,
  last_status_update TEXT NOT NULL DEFAULT (datetime('now')),
  operational_remarks TEXT,
  responsible_officer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  responsible_officer_name TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (campaign_id, settlement_id)
);

CREATE TABLE IF NOT EXISTS zero_dose_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  identified_count INTEGER NOT NULL DEFAULT 0 CHECK (identified_count >= 0),
  linked_count INTEGER NOT NULL DEFAULT 0 CHECK (linked_count >= 0),
  vaccinated_count INTEGER NOT NULL DEFAULT 0 CHECK (vaccinated_count >= 0),
  unique_child_code TEXT,
  dedup_verified INTEGER NOT NULL DEFAULT 1,
  follow_up_notes TEXT,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS under_vaccinated_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  identified_count INTEGER NOT NULL DEFAULT 0 CHECK (identified_count >= 0),
  linked_count INTEGER NOT NULL DEFAULT 0 CHECK (linked_count >= 0),
  vaccinated_count INTEGER NOT NULL DEFAULT 0 CHECK (vaccinated_count >= 0),
  unique_child_code TEXT,
  dedup_verified INTEGER NOT NULL DEFAULT 1,
  follow_up_notes TEXT,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS vaccination_teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  teams_deployed INTEGER NOT NULL DEFAULT 0 CHECK (teams_deployed >= 0),
  teams_expected_to_report INTEGER NOT NULL DEFAULT 0 CHECK (teams_expected_to_report >= 0),
  teams_reported INTEGER NOT NULL DEFAULT 0 CHECK (teams_reported >= 0),
  geographical_assignment_note TEXT,
  performance_notes TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (campaign_id, campaign_day_id, woreda_id)
);

CREATE TABLE IF NOT EXISTS social_mobilization_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
  woreda_id INTEGER NOT NULL REFERENCES woredas(id) ON DELETE RESTRICT,
  households_visited INTEGER NOT NULL DEFAULT 0 CHECK (households_visited >= 0),
  caregivers_group_discussions INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_group_discussions >= 0),
  caregivers_home_ipc INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_home_ipc >= 0),
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (campaign_id, campaign_day_id, woreda_id)
);

CREATE TABLE IF NOT EXISTS report_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  submission_number INTEGER NOT NULL,
  submitted_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  snapshot_payload_json TEXT NOT NULL,
  submission_note TEXT,
  UNIQUE (daily_report_id, submission_number)
);

CREATE TABLE IF NOT EXISTS report_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  submission_id INTEGER NOT NULL REFERENCES report_submissions(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED','REVIEW_STARTED','APPROVED','RETURNED','CORRECTION_REQUESTED','CORRECTION_APPROVED','CORRECTION_REJECTED')),
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_role_code TEXT NOT NULL,
  comments TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS report_correction_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  proposed_changes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_comment TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'SYSTEM',
  related_entity_type TEXT,
  related_entity_id INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  before_state_json TEXT,
  after_state_json TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  description TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS operational_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE SET NULL,
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  alert_code TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('REPORTING','COVERAGE','VACCINE','SECURITY','TEAMS','SURVEILLANCE')),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM','LOW')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  metric_value TEXT,
  threshold_value TEXT,
  dedup_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at TEXT,
  acknowledgement_note TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TEXT,
  resolution_note TEXT,
  first_detected_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_detected_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS backup_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  backup_type TEXT NOT NULL DEFAULT 'MANUAL_SNAPSHOT',
  file_name TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  db_dialect TEXT NOT NULL DEFAULT 'sqlite',
  schema_version INTEGER NOT NULL DEFAULT 3,
  app_version TEXT NOT NULL DEFAULT '2.0.0',
  validation_status TEXT NOT NULL DEFAULT 'VALIDATED',
  last_validated_at TEXT,
  validation_summary_json TEXT NOT NULL DEFAULT '{}',
  is_automatic INTEGER NOT NULL DEFAULT 0,
  triggered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS administrative_structures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  version TEXT NOT NULL DEFAULT '1.0',
  source_checksum TEXT,
  is_system_preserved INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS administrative_structure_units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  structure_id INTEGER NOT NULL REFERENCES administrative_structures(id) ON DELETE CASCADE,
  zone_town_city TEXT NOT NULL,
  administration TEXT NOT NULL,
  administration_full_name TEXT NOT NULL,
  woreda_name TEXT NOT NULL,
  old_zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL,
  old_woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL,
  display_order INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (structure_id, zone_town_city, administration, woreda_name)
);

CREATE TABLE IF NOT EXISTS administrative_import_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  structure_id INTEGER NOT NULL REFERENCES administrative_structures(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_checksum_sha256 TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('VALIDATED','COMPLETED','FAILED')),
  validation_summary_json TEXT NOT NULL DEFAULT '{}',
  imported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS administrative_unit_mappings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  new_unit_id INTEGER NOT NULL UNIQUE REFERENCES administrative_structure_units(id) ON DELETE CASCADE,
  old_woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL,
  mapping_status TEXT NOT NULL DEFAULT 'UNMAPPED' CHECK (mapping_status IN ('UNMAPPED','CONFIRMED','UNMATCHED')),
  notes TEXT,
  mapped_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS smtp_configurations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL DEFAULT 587 CHECK (smtp_port BETWEEN 1 AND 65535),
  encryption TEXT NOT NULL DEFAULT 'STARTTLS' CHECK (encryption IN ('NONE','SSL_TLS','STARTTLS')),
  smtp_username TEXT,
  smtp_password_encrypted TEXT,
  sender_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau \u2013 OHB-PCMS',
  sender_email TEXT NOT NULL,
  reply_to_email TEXT,
  connection_timeout_sec INTEGER NOT NULL DEFAULT 15 CHECK (connection_timeout_sec BETWEEN 3 AND 120),
  validate_certificates INTEGER NOT NULL DEFAULT 1,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  last_tested_at TEXT,
  last_test_status TEXT,
  last_test_message TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_notification_settings (
  event_key TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  description TEXT,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  recipient_scope TEXT NOT NULL DEFAULT 'TARGET_USER' CHECK (recipient_scope IN ('TARGET_USER','ADMINS','COORDINATORS','ALL_ACTIVE_USERS')),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_templates (
  event_key TEXT PRIMARY KEY,
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau \u2013 OHB-PCMS',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_delivery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedup_key TEXT,
  recipient_email TEXT NOT NULL,
  recipient_name TEXT,
  subject TEXT NOT NULL,
  notification_type TEXT NOT NULL,
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('QUEUED','SENT','DELIVERY_CONFIRMED','FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  provider_message_id TEXT,
  smtp_response TEXT,
  error_message TEXT,
  triggered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  confirmed_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_targets_woreda
  ON campaign_targets (campaign_id, woreda_id) WHERE settlement_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_targets_settlement
  ON campaign_targets (campaign_id, woreda_id, settlement_id) WHERE settlement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_reports_woreda_day
  ON daily_reports (campaign_id, campaign_day_id, woreda_id) WHERE settlement_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_reports_settlement_day
  ON daily_reports (campaign_id, campaign_day_id, settlement_id) WHERE settlement_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_daily_reports_campaign_day_status
  ON daily_reports (campaign_id, campaign_day_id, status);
CREATE INDEX IF NOT EXISTS ix_security_areas_campaign_woreda
  ON security_affected_areas (campaign_id, woreda_id, accessibility_status);
CREATE INDEX IF NOT EXISTS ix_surveillance_campaign_type
  ON surveillance_alerts (campaign_id, alert_type, status);
CREATE INDEX IF NOT EXISTS ix_operational_alerts_campaign_status
  ON operational_alerts (campaign_id, status, severity);
CREATE INDEX IF NOT EXISTS ix_campaigns_year_round
  ON campaigns (campaign_year, round_number);
CREATE INDEX IF NOT EXISTS ix_audit_logs_created
  ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_email_logs_created
  ON email_delivery_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_email_logs_status_type
  ON email_delivery_logs (delivery_status, notification_type);
CREATE TABLE IF NOT EXISTS branding_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  system_name TEXT NOT NULL DEFAULT 'OHB-PCMS',
  full_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau \xB7 Polio Campaign Management System',
  short_name TEXT NOT NULL DEFAULT 'OHB-PCMS',
  organization_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau',
  tagline TEXT NOT NULL DEFAULT 'Polio Eradication & SIA Operations',
  footer_text TEXT NOT NULL DEFAULT 'Oromia Health Bureau \xB7 Polio Eradication & SIA Operations',
  contact_info TEXT DEFAULT '',
  copyright_text TEXT DEFAULT '\xA9 Oromia Health Bureau',
  login_welcome_heading TEXT NOT NULL DEFAULT 'Sign In to OHB-PCMS',
  login_subtitle TEXT NOT NULL DEFAULT 'Oromia Health Bureau \xB7 Polio Campaign Management System',
  login_description TEXT NOT NULL DEFAULT 'Real-time SIA vaccination monitoring, nOPV2/bOPV cold-chain accountability, AFP/AEFI surveillance, and security-affected settlement tracking.',
  login_footer_text TEXT NOT NULL DEFAULT 'Oromia Health Bureau \xB7 Polio Eradication & SIA Operations',
  login_announcement TEXT DEFAULT '',
  primary_color TEXT NOT NULL DEFAULT '#3A99CF',
  secondary_color TEXT NOT NULL DEFAULT '#485EA9',
  accent_color TEXT NOT NULL DEFAULT '#D29441',
  sidebar_bg TEXT NOT NULL DEFAULT '#FFFFFF',
  header_bg TEXT NOT NULL DEFAULT '#FFFFFF',
  button_bg TEXT NOT NULL DEFAULT '#485EA9',
  button_text_color TEXT NOT NULL DEFAULT '#FFFFFF',
  dashboard_bg TEXT NOT NULL DEFAULT '#F5F7FA',
  card_bg TEXT NOT NULL DEFAULT '#FFFFFF',
  card_border_color TEXT NOT NULL DEFAULT '#E2E8F0',
  text_primary TEXT NOT NULL DEFAULT '#0F172A',
  text_secondary TEXT NOT NULL DEFAULT '#475569',
  footer_bg TEXT NOT NULL DEFAULT '#FFFFFF',
  footer_text_color TEXT NOT NULL DEFAULT '#475569',
  border_radius_px INTEGER NOT NULL DEFAULT 8,
  heading_font TEXT NOT NULL DEFAULT 'Arial Bold',
  body_font TEXT NOT NULL DEFAULT 'Arial Regular',
  logo_max_height_px INTEGER NOT NULL DEFAULT 40,
  show_footer_branding INTEGER NOT NULL DEFAULT 1,
  header_style TEXT NOT NULL DEFAULT 'light',
  sidebar_style TEXT NOT NULL DEFAULT 'light',
  button_style TEXT NOT NULL DEFAULT 'solid',
  card_style TEXT NOT NULL DEFAULT 'bordered',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branding_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_slot TEXT NOT NULL UNIQUE CHECK (asset_slot IN (
    'primary_logo','secondary_logo','login_logo','sidebar_logo','footer_logo','mobile_logo',
    'login_background','favicon_ico','favicon_png','favicon_svg','apple_touch_icon'
  )),
  original_filename TEXT NOT NULL,
  stored_filename TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  width_px INTEGER,
  height_px INTEGER,
  checksum_sha256 TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branding_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  previous_state_json TEXT,
  new_state_json TEXT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS role_settings_visibility (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role_code TEXT NOT NULL,
  section_key TEXT NOT NULL,
  is_visible INTEGER NOT NULL DEFAULT 1,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (role_code, section_key)
);

CREATE TABLE IF NOT EXISTS excel_sync_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_year INTEGER NOT NULL,
  round_number INTEGER NOT NULL,
  dataset_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_ext TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL DEFAULT 0,
  file_checksum_sha256 TEXT NOT NULL,
  stored_file_path TEXT NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'PENDING_VALIDATION' CHECK (
    sync_status IN (
      'PENDING_VALIDATION',
      'VALIDATION_COMPLETED',
      'READY_TO_IMPORT',
      'IMPORTING',
      'SUCCESSFULLY_SYNCHRONIZED',
      'PARTIALLY_SYNCHRONIZED',
      'FAILED',
      'ROLLED_BACK'
    )
  ),
  conflict_mode TEXT NOT NULL DEFAULT 'UPSERT' CHECK (conflict_mode IN ('INSERT_NEW','UPDATE_EXISTING','UPSERT')),
  target_report_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (target_report_status IN ('DRAFT','SUBMITTED','APPROVED')),
  selected_worksheets_json TEXT NOT NULL DEFAULT '[]',
  mapping_json TEXT NOT NULL DEFAULT '{}',
  validation_summary_json TEXT NOT NULL DEFAULT '{}',
  validation_errors_json TEXT NOT NULL DEFAULT '[]',
  failed_records_json TEXT NOT NULL DEFAULT '[]',
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  invalid_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  ambiguous_rows INTEGER NOT NULL DEFAULT 0,
  new_rows_planned INTEGER NOT NULL DEFAULT 0,
  update_rows_planned INTEGER NOT NULL DEFAULT 0,
  inserted_rows INTEGER NOT NULL DEFAULT 0,
  updated_rows INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  pre_import_backup_id INTEGER REFERENCES backup_records(id) ON DELETE SET NULL,
  pre_import_backup_file TEXT,
  error_message TEXT,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  validated_at TEXT,
  confirmed_at TEXT,
  completed_at TEXT,
  rolled_back_at TEXT
);

CREATE TABLE IF NOT EXISTS excel_sync_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_job_id INTEGER NOT NULL REFERENCES excel_sync_jobs(id) ON DELETE CASCADE,
  seq_order INTEGER NOT NULL,
  target_table TEXT NOT NULL,
  record_id INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE')),
  before_row_json TEXT,
  after_row_json TEXT,
  rolled_back INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS ix_email_logs_dedup
  ON email_delivery_logs (dedup_key);
CREATE INDEX IF NOT EXISTS ix_branding_history_created
  ON branding_history (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_role_visibility_role
  ON role_settings_visibility (role_code);
CREATE INDEX IF NOT EXISTS ix_excel_sync_jobs_campaign
  ON excel_sync_jobs (campaign_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_excel_sync_changes_job
  ON excel_sync_changes (sync_job_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS ix_user_invitations_user
  ON user_invitations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_user_invitations_status
  ON user_invitations (status);
CREATE INDEX IF NOT EXISTS ix_admin_structure_units_hierarchy
  ON administrative_structure_units (structure_id, zone_town_city, administration);
CREATE INDEX IF NOT EXISTS ix_admin_structure_units_old_woreda
  ON administrative_structure_units (old_woreda_id);
CREATE INDEX IF NOT EXISTS ix_admin_unit_mappings_old_woreda
  ON administrative_unit_mappings (old_woreda_id);
`;
var POSTGRES_SCHEMA_SQL = SQLITE_SCHEMA_SQL.replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, "BIGSERIAL PRIMARY KEY").replace(/INTEGER REFERENCES/g, "BIGINT REFERENCES").replace(/INTEGER NOT NULL REFERENCES/g, "BIGINT NOT NULL REFERENCES").replace(/INTEGER UNIQUE REFERENCES/g, "BIGINT UNIQUE REFERENCES").replace(/INTEGER NOT NULL UNIQUE REFERENCES/g, "BIGINT NOT NULL UNIQUE REFERENCES").replace(/REAL/g, "DOUBLE PRECISION").replace(/DEFAULT \(datetime\('now'\)\)/g, "DEFAULT NOW()");
var CURRENT_SCHEMA_VERSION = 3;
var SCHEMA_MIGRATIONS_LIST = [
  { version: "001_initial_pcms", name: "Baseline OHB-PCMS core schema" },
  { version: "002_branding_visibility_sync", name: "Branding, role settings visibility, campaign years/rounds & Excel sync" },
  { version: "003_invitations_backup_admin_structures", name: "Automated user invitations, hardened backup/restore metadata & New/Old Oromia administrative structures" }
];
async function ensureSchema(db) {
  const ddl = db.dialect === "postgres" ? POSTGRES_SCHEMA_SQL : SQLITE_SCHEMA_SQL;
  await db.execRaw(ddl);
  if (db.dialect === "postgres") {
    await db.execRaw(
      `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS campaign_year_id BIGINT REFERENCES campaign_years(id) ON DELETE RESTRICT;
       ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS round_label TEXT;
       ALTER TABLE users ADD COLUMN IF NOT EXISTS invitation_status TEXT NOT NULL DEFAULT 'ACTIVATED';
       ALTER TABLE users ADD COLUMN IF NOT EXISTS activated_at TEXT;
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS db_dialect TEXT NOT NULL DEFAULT 'postgres';
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 3;
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS app_version TEXT NOT NULL DEFAULT '2.0.0';
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'VALIDATED';
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS last_validated_at TEXT;
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS validation_summary_json TEXT NOT NULL DEFAULT '{}';
       ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS is_automatic INTEGER NOT NULL DEFAULT 0;
       ALTER TABLE administrative_structures ADD COLUMN IF NOT EXISTS version TEXT NOT NULL DEFAULT '1.0';
       ALTER TABLE administrative_structures ADD COLUMN IF NOT EXISTS source_checksum TEXT;`
    );
  } else {
    const ensureSqliteCol = async (table, col, ddlDef) => {
      const cols = await db.query(`PRAGMA table_info(${table})`);
      if (!cols.some((c) => c.name === col)) {
        await db.execute(`ALTER TABLE ${table} ADD COLUMN ${ddlDef}`);
      }
    };
    await ensureSqliteCol("campaigns", "campaign_year_id", "campaign_year_id INTEGER REFERENCES campaign_years(id) ON DELETE RESTRICT");
    await ensureSqliteCol("campaigns", "round_label", "round_label TEXT");
    await ensureSqliteCol("users", "invitation_status", "invitation_status TEXT NOT NULL DEFAULT 'ACTIVATED'");
    await ensureSqliteCol("users", "activated_at", "activated_at TEXT");
    await ensureSqliteCol("backup_records", "db_dialect", "db_dialect TEXT NOT NULL DEFAULT 'sqlite'");
    await ensureSqliteCol("backup_records", "schema_version", "schema_version INTEGER NOT NULL DEFAULT 3");
    await ensureSqliteCol("backup_records", "app_version", "app_version TEXT NOT NULL DEFAULT '2.0.0'");
    await ensureSqliteCol("backup_records", "validation_status", "validation_status TEXT NOT NULL DEFAULT 'VALIDATED'");
    await ensureSqliteCol("backup_records", "last_validated_at", "last_validated_at TEXT");
    await ensureSqliteCol("backup_records", "validation_summary_json", "validation_summary_json TEXT NOT NULL DEFAULT '{}'");
    await ensureSqliteCol("backup_records", "is_automatic", "is_automatic INTEGER NOT NULL DEFAULT 0");
    await ensureSqliteCol("administrative_structures", "version", "version TEXT NOT NULL DEFAULT '1.0'");
    await ensureSqliteCol("administrative_structures", "source_checksum", "source_checksum TEXT");
  }
  for (const mig of SCHEMA_MIGRATIONS_LIST) {
    const exists = await db.queryOne(
      `SELECT version FROM schema_migrations WHERE version = $1`,
      [mig.version]
    );
    if (!exists) {
      await db.execute(
        `INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`,
        [mig.version, mig.name]
      );
    }
  }
}

// server/db/seed.ts
import fs5 from "node:fs";
import path5 from "node:path";

// server/utils/csv.ts
function parseCsvRecords(content) {
  const clean = content.replace(/^\uFEFF/, "");
  const rows = [];
  let currentRow = [];
  let currentField = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const records = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0] === "") continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c] ?? "";
    }
    records.push(obj);
  }
  return records;
}
function normalizeGeoKey(input) {
  return input.trim().toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, "");
}
var ZONE_CANONICAL_ALIASES = {
  northshewa: "North shoa",
  northshoa: "North shoa",
  bunobedel: "Buno Bedele",
  bunobedele: "Buno Bedele",
  eastwollegga: "East Wollega",
  eastwollega: "East Wollega",
  southwesthewa: "south West Shewa",
  southwestshewa: "south West Shewa",
  arsi: "Arsi Zone",
  arsizone: "Arsi Zone",
  ambotown: "AmboTown",
  holetatown: "Holeta town"
};
var WOREDA_CANONICAL_ALIASES = {
  chewaka: "Chawaqa",
  mako: "Makoo",
  adamitulujidocombolcha: "Adami Tulu Jido Kombolicha",
  harolimu: "Haro Limu",
  limu: "Limmu",
  gobyseyo: "Gobu sayo",
  jimaarjo: "Jimma arjo",
  sebaboru: "Saba Boru",
  horobulluk: "Horo Buluk",
  derra: "Dera",
  girarjaeso: "Girar Jarso",
  hidebuabote: "Hidabu Abote",
  kuyyuu: "Kuyu",
  warajarso: "Wera Jarso",
  wachale: "Wuchale",
  yayagulele: "Yaya Gulale",
  berek: "Berek Woreda",
  mulo: "Mulo Woreda",
  sululta: "sululta woreda",
  negellearsirural: "Negele Arsi Rural",
  abunagindeberet: "Abuna Gindebert",
  adeaberga: "Adea berga",
  bakkotibe: "Bako Tibe",
  direenchini: "Dire Inchinni",
  elfeta: "Ilfata",
  iluugelan: "Ilu Gelan",
  metawelkite: "Meta Wekite",
  shanankolu: "Shenan Kolu"
};
function resolveCanonicalZoneName(rawZone) {
  const trimmed = rawZone.trim();
  const key = normalizeGeoKey(trimmed);
  return ZONE_CANONICAL_ALIASES[key] ?? trimmed;
}
function resolveCanonicalWoredaName(rawWoreda) {
  const trimmed = rawWoreda.trim();
  const key = normalizeGeoKey(trimmed);
  return WOREDA_CANONICAL_ALIASES[key] ?? trimmed;
}

// server/utils/security.ts
import crypto from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
import jwt from "jsonwebtoken";
var cachedRuntimeSecrets = null;
function getRuntimeSecrets() {
  if (cachedRuntimeSecrets) return cachedRuntimeSecrets;
  const dataDir = process.env.DATA_DIR ? path2.resolve(process.cwd(), process.env.DATA_DIR) : path2.resolve(process.cwd(), "data");
  const secretsFile = path2.join(dataDir, ".runtime_secrets.json");
  try {
    if (fs2.existsSync(secretsFile)) {
      const parsed = JSON.parse(fs2.readFileSync(secretsFile, "utf8"));
      if (typeof parsed.jwtSecret === "string" && parsed.jwtSecret.length >= 32 && typeof parsed.smtpVaultSecret === "string" && parsed.smtpVaultSecret.length >= 32) {
        cachedRuntimeSecrets = {
          jwtSecret: parsed.jwtSecret,
          smtpVaultSecret: parsed.smtpVaultSecret
        };
        return cachedRuntimeSecrets;
      }
    }
  } catch {
  }
  const generated = {
    jwtSecret: crypto.randomBytes(32).toString("hex"),
    smtpVaultSecret: crypto.randomBytes(32).toString("hex")
  };
  try {
    fs2.mkdirSync(dataDir, { recursive: true });
    fs2.writeFileSync(secretsFile, JSON.stringify(generated, null, 2), { mode: 384 });
    fs2.chmodSync(secretsFile, 384);
  } catch {
  }
  cachedRuntimeSecrets = generated;
  return cachedRuntimeSecrets;
}
function getJwtSecret() {
  const candidate = (process.env.SECRET_KEY || process.env.JWT_SECRET || "").trim();
  if (candidate && candidate.length >= 16 && !/GENERATE_A_SECURE|CHANGE_ME|REPLACE_WITH/i.test(candidate)) {
    return candidate;
  }
  return getRuntimeSecrets().jwtSecret;
}
function getAccessTokenExpirySeconds() {
  const mins = Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || 60);
  return Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : 3600;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, "hex");
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}
function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}
function signAccessToken(userId, username, roleCode, jti) {
  return jwt.sign(
    { sub: String(userId), username, roleCode, jti, type: "access" },
    getJwtSecret(),
    { expiresIn: getAccessTokenExpirySeconds() }
  );
}
function signRefreshToken(userId, jti) {
  return jwt.sign(
    { sub: String(userId), jti, type: "refresh" },
    getJwtSecret(),
    { expiresIn: "7d" }
  );
}
function verifyJwtToken(token) {
  return jwt.verify(token, getJwtSecret());
}
function getSmtpVaultKey() {
  const dedicated = (process.env.SMTP_ENCRYPTION_KEY || "").trim();
  const baseSecret = dedicated && dedicated.length >= 16 && !/CHANGE_ME|REPLACE_WITH|GENERATE_A_SECURE/i.test(dedicated) ? Buffer.from(dedicated, "utf8") : (() => {
    const candidate = (process.env.SECRET_KEY || process.env.JWT_SECRET || "").trim();
    if (candidate && candidate.length >= 16 && !/GENERATE_A_SECURE|CHANGE_ME|REPLACE_WITH/i.test(candidate)) {
      return Buffer.from(candidate, "utf8");
    }
    return Buffer.from(getRuntimeSecrets().smtpVaultSecret, "utf8");
  })();
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      baseSecret,
      Buffer.from("ohb-pcms-smtp-vault-salt-v1", "utf8"),
      Buffer.from("ohb-pcms-aes-256-gcm", "utf8"),
      32
    )
  );
}
function encryptSecret(plaintext) {
  const key = getSmtpVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptSecret(stored) {
  if (!stored) return "";
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted credential format.");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = getSmtpVaultKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

// server/db/campaignSetup.ts
function addDaysIso(startIso, deltaDays) {
  const d = /* @__PURE__ */ new Date(`${startIso}T00:00:00Z`);
  return new Date(d.getTime() + deltaDays * 864e5).toISOString().slice(0, 10);
}
async function initializeYearAndRounds(tx, opts) {
  const yearNum = Number(opts.year);
  const yearName = (opts.name || `${yearNum} Polio SIA Campaign Year`).trim();
  const yearStatus = opts.status || "PLANNED";
  const isActive = opts.isActive !== false ? 1 : 0;
  const isDefault = opts.isDefault ? 1 : 0;
  const totalDays = Math.max(1, Number(opts.totalDays || 6));
  const divisorDays = Math.max(1, Number(opts.targetDivisorDays || 4));
  const nopv2Doses = Math.max(1, Number(opts.nopv2DosesPerVial || 50));
  const bopvDoses = Math.max(1, Number(opts.bopvDosesPerVial || 20));
  const createdBy = opts.createdBy ?? null;
  if (isDefault === 1) {
    await tx.execute(`UPDATE campaign_years SET is_default = 0 WHERE year <> $1`, [yearNum]);
  }
  let yearRow = await tx.queryOne(
    `SELECT id FROM campaign_years WHERE year = $1`,
    [yearNum]
  );
  let campaignYearId;
  if (!yearRow) {
    campaignYearId = await tx.insertReturningId(
      `INSERT INTO campaign_years (year, name, status, is_active, is_default, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [yearNum, yearName, yearStatus, isActive, isDefault, createdBy]
    );
  } else {
    campaignYearId = Number(yearRow.id);
    if (isDefault === 1) {
      await tx.execute(
        `UPDATE campaign_years SET is_default = 1, is_active = 1, updated_at = $1 WHERE id = $2`,
        [(/* @__PURE__ */ new Date()).toISOString(), campaignYearId]
      );
    }
  }
  const templateCampaign = await tx.queryOne(
    `SELECT campaign_id AS id FROM security_affected_areas GROUP BY campaign_id ORDER BY COUNT(*) DESC, campaign_id ASC LIMIT 1`
  );
  const ensureRound = async (roundNumber) => {
    const existingRoundLink = await tx.queryOne(
      `SELECT campaign_id FROM campaign_rounds WHERE campaign_year_id = $1 AND round_number = $2`,
      [campaignYearId, roundNumber]
    );
    if (existingRoundLink) {
      return Number(existingRoundLink.campaign_id);
    }
    const roundLabel = `Round ${roundNumber}`;
    let existingCampaign = await tx.queryOne(
      `SELECT id, status FROM campaigns WHERE campaign_year = $1 AND round_number = $2 ORDER BY id ASC LIMIT 1`,
      [yearNum, roundNumber]
    );
    let campaignId;
    let roundStatus = roundNumber === 1 && yearStatus === "ACTIVE" ? "ACTIVE" : yearStatus;
    if (existingCampaign) {
      campaignId = Number(existingCampaign.id);
      roundStatus = existingCampaign.status || roundStatus;
      await tx.execute(
        `UPDATE campaigns SET campaign_year_id = $1, round_label = COALESCE(round_label, $2) WHERE id = $3`,
        [campaignYearId, roundLabel, campaignId]
      );
    } else {
      const startIso = roundNumber === 1 ? opts.round1StartDate || `${yearNum}-03-01` : opts.round2StartDate || `${yearNum}-09-01`;
      const endIso = addDaysIso(startIso, totalDays - 1);
      const code = `${yearNum}-R${roundNumber}-NOPV2-BOPV`;
      const cname = `${yearNum} ${roundLabel} nOPV2 and bOPV Co-administration`;
      campaignId = await tx.insertReturningId(
        `INSERT INTO campaigns (
          code, name, campaign_year, campaign_year_id, round_number, round_label,
          vaccines_used_json, nopv2_doses_per_vial, bopv_doses_per_vial,
          total_days, target_divisor_days, include_60_120m_in_total,
          include_lost_in_wastage, wastage_alert_threshold_pct,
          start_date, end_date, status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, '["nOPV2","bOPV"]', $7, $8, $9, $10, 0, 0, 15.0, $11, $12, $13, $14)`,
        [
          code,
          cname,
          yearNum,
          campaignYearId,
          roundNumber,
          roundLabel,
          nopv2Doses,
          bopvDoses,
          totalDays,
          divisorDays,
          startIso,
          endIso,
          roundStatus,
          createdBy
        ]
      );
      for (let d = 1; d <= totalDays; d++) {
        await tx.execute(
          `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
           VALUES ($1, $2, $3, $4, $5)`,
          [campaignId, d, `Day ${d}`, addDaysIso(startIso, d - 1), d <= divisorDays ? "REGULAR" : "MOP_UP"]
        );
      }
      await tx.execute(
        `INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target, created_by)
         SELECT $1, w.id, 0, $2
         FROM woredas w
         WHERE w.is_active = 1
           AND NOT EXISTS (
             SELECT 1 FROM campaign_targets ct
             WHERE ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
           )`,
        [campaignId, createdBy]
      );
      if (templateCampaign && templateCampaign.id !== campaignId) {
        await tx.execute(
          `INSERT INTO security_affected_areas (
            campaign_id, woreda_id, settlement_id, source_sn,
            security_classification, accessibility_status, unreached_population,
            sub_zone_note, operational_remarks
          )
          SELECT $1, saa.woreda_id, saa.settlement_id, saa.source_sn,
                 saa.security_classification, 'UNDER_ASSESSMENT', 0,
                 saa.sub_zone_note, 'Initialized security-affected settlement register for round.'
          FROM security_affected_areas saa
          WHERE saa.campaign_id = $2
            AND NOT EXISTS (
              SELECT 1 FROM security_affected_areas ex
              WHERE ex.campaign_id = $1 AND ex.settlement_id = saa.settlement_id
            )`,
          [campaignId, templateCampaign.id]
        );
      }
    }
    await tx.execute(
      `INSERT INTO campaign_rounds (campaign_year_id, round_number, campaign_id, round_label, is_active, status)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        campaignYearId,
        roundNumber,
        campaignId,
        roundLabel,
        roundStatus === "ARCHIVED" ? 0 : 1,
        roundStatus
      ]
    );
    return campaignId;
  };
  const round1CampaignId = await ensureRound(1);
  const round2CampaignId = await ensureRound(2);
  return { campaignYearId, round1CampaignId, round2CampaignId };
}
async function syncExistingCampaignYearsAndRounds(db) {
  const existingCampaigns = await db.query(`SELECT id, campaign_year, status FROM campaigns ORDER BY campaign_year ASC, round_number ASC, id ASC`);
  if (existingCampaigns.length === 0) return;
  const hasDefaultYear = await db.queryOne(
    `SELECT id FROM campaign_years WHERE is_default = 1 LIMIT 1`
  );
  const distinctYears = Array.from(new Set(existingCampaigns.map((c) => Number(c.campaign_year))));
  const activeCampaign = existingCampaigns.find((c) => c.status === "ACTIVE") || existingCampaigns[0];
  const defaultYearNum = Number(activeCampaign.campaign_year);
  await db.transaction(async (tx) => {
    for (const yr of distinctYears) {
      const hasActive = existingCampaigns.some((c) => Number(c.campaign_year) === yr && c.status === "ACTIVE");
      await initializeYearAndRounds(tx, {
        year: yr,
        name: `${yr} Polio SIA Campaign Year`,
        status: hasActive ? "ACTIVE" : "PLANNED",
        isActive: true,
        isDefault: !hasDefaultYear && yr === defaultYearNum
      });
    }
  });
}

// server/services/emailService.ts
import nodemailer from "nodemailer";
var DEFAULT_SENDER_NAME = "Oromia Health Bureau \u2013 OHB-PCMS";
var EMAIL_NOTIFICATION_EVENTS = [
  {
    eventKey: "USER_INVITATION",
    eventName: "User Account Invitation & Activation",
    description: "Sent when an authorized administrator invites a new user to activate their OHB-PCMS account and create their own password.",
    recipientScope: "TARGET_USER",
    defaultEnabled: true,
    subjectTemplate: "Welcome to OHB-PCMS \u2013 Complete Your Account Setup",
    bodyTemplate: "Dear {{user_name}},\n\nYou have been invited to join the Oromia Health Bureau Polio Campaign Management System (OHB-PCMS).\n\nAssigned Role: {{role_name}}\nUsername: {{username}}\nGeographical Assignment: {{geo_scope}}\nInvitation Expires: {{expires_at}} ({{expiration_hours}} hours)\n\nActivate your account and set your personal password using the single-use link below:\n{{activation_link}}\n\nFor security, no password was generated or sent in this message. If you did not expect this invitation, please contact your OHB administrator."
  },
  {
    eventKey: "NEW_USER_CREATED",
    eventName: "New User Account Creation",
    description: "Sent to newly provisioned OHB-PCMS officers with account confirmation and sign-in details.",
    recipientScope: "TARGET_USER",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Account Created for {{user_name}}",
    bodyTemplate: "Dear {{user_name}},\n\nYour OHB-PCMS account ({{username}}) has been created for {{campaign_year}} ({{campaign_round}}) polio campaign operations.\n\nPlease sign in via the official OHB-PCMS portal on {{submission_date}} and change your initial password upon first login."
  },
  {
    eventKey: "PASSWORD_RESET_REQUEST",
    eventName: "Password Reset Requests",
    description: "Sent when a user requests a password reset link through the sign-in portal.",
    recipientScope: "TARGET_USER",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Password Reset Request",
    bodyTemplate: "Dear {{user_name}},\n\nA password reset was requested for your {{system_name}} account on {{submission_date}}.\n\nUse the secure reset link or token below within 1 hour:\n{{reset_link}}\n\nIf you did not request this change, contact your OHB Super Administrator immediately."
  },
  {
    eventKey: "ADMIN_PASSWORD_RESET",
    eventName: "Administrator-Issued Password Reset Notifications",
    description: "Sent to a user when an administrator issues a password reset token.",
    recipientScope: "TARGET_USER",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Administrator Password Reset Issued",
    bodyTemplate: "Dear {{user_name}},\n\nAn OHB-PCMS administrator issued a password reset for your account on {{submission_date}}.\n\nComplete your password update using the secure link or administrator-issued token:\n{{reset_link}}\n\nThis reset credential expires in 24 hours."
  },
  {
    eventKey: "CAMPAIGN_YEAR_ACTIVATION",
    eventName: "Campaign Year Activation",
    description: "Notifies campaign users when an annual polio SIA campaign year is activated or set as default.",
    recipientScope: "COORDINATORS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Campaign Year {{campaign_year}} Activated",
    bodyTemplate: "Dear {{user_name}},\n\nCampaign Year {{campaign_year}} has been activated in {{system_name}} on {{submission_date}}.\n\nAll dashboards, reporting workflows, and analytics are ready for {{campaign_year}} ({{campaign_round}}) operations."
  },
  {
    eventKey: "CAMPAIGN_ROUND_ACTIVATION",
    eventName: "Campaign Round Activation",
    description: "Notifies operational staff when Round 1 or Round 2 of a campaign year is activated.",
    recipientScope: "COORDINATORS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] {{campaign_year}} {{campaign_round}} Activated",
    bodyTemplate: "Dear {{user_name}},\n\n{{campaign_round}} of Campaign Year {{campaign_year}} is now ACTIVE as of {{submission_date}}.\n\nAssigned Woreda and Zone officers may begin submitting daily administrative reports, vaccine stock ledgers, and surveillance updates."
  },
  {
    eventKey: "NEW_CAMPAIGN_DATA_UPLOAD",
    eventName: "New Campaign Data Uploads",
    description: "Confirms when a campaign workbook import batch is validated and committed.",
    recipientScope: "ADMINS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Campaign Data Uploaded ({{campaign_year}} \xB7 {{campaign_round}})",
    bodyTemplate: "Dear {{user_name}},\n\nA campaign data upload ({{file_name}}) was successfully imported into {{system_name}} for {{campaign_year}} {{campaign_round}} on {{submission_date}}.\n\nImported rows: {{imported_count}}."
  },
  {
    eventKey: "DATA_UPLOAD_FAILURE",
    eventName: "Data Upload or Processing Failures",
    description: "Alerts administrators and the uploader when a workbook upload or validation fails.",
    recipientScope: "ADMINS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Data Upload Failure Alert ({{campaign_year}})",
    bodyTemplate: "Dear {{user_name}},\n\nA data upload or validation failure occurred in {{system_name}} on {{submission_date}} for {{campaign_year}} {{campaign_round}}.\n\nFile: {{file_name}}\nDetails: {{error_summary}}\n\nPlease review the workbook formatting and re-submit."
  },
  {
    eventKey: "IMPORTANT_SYSTEM_ALERT",
    eventName: "Important System Alerts",
    description: "Broadcasts critical early-warning alerts, AFP surveillance triggers, and cold-chain discrepancies.",
    recipientScope: "ADMINS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Important Alert: {{alert_title}}",
    bodyTemplate: "Dear {{user_name}},\n\nAn important system alert ({{alert_severity}}) was detected in {{system_name}} on {{submission_date}} for {{campaign_year}} {{campaign_round}}:\n\n{{alert_title}}\n{{error_summary}}\n\nSign in to the Early Warning Alerts center to review and acknowledge."
  },
  {
    eventKey: "REPORTING_DEADLINE_REMINDER",
    eventName: "Reporting Deadline Reminders",
    description: "Reminds coordinators and officers of pending or overdue daily campaign reports.",
    recipientScope: "COORDINATORS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Reporting Deadline Reminder ({{campaign_year}} \xB7 {{campaign_round}})",
    bodyTemplate: "Dear {{user_name}},\n\nThis is a reminder to finalize and submit all pending daily campaign reports for {{campaign_year}} {{campaign_round}} as of {{submission_date}}.\n\nSummary: {{error_summary}}"
  },
  {
    eventKey: "SYSTEM_MAINTENANCE",
    eventName: "System Maintenance Notifications",
    description: "Informs active users of scheduled OHB-PCMS maintenance windows or platform updates.",
    recipientScope: "ALL_ACTIVE_USERS",
    defaultEnabled: true,
    subjectTemplate: "[{{system_name}}] Scheduled System Maintenance Notice",
    bodyTemplate: "Dear {{user_name}},\n\nPlease note the upcoming {{system_name}} maintenance window communicated on {{submission_date}}:\n\n{{maintenance_window}}\n\nAll campaign data remains safely preserved. Contact your administrator if urgent access is required."
  }
];
var EMAIL_RE = /^[^\s@<>()[\]\\,;:\s@"]+@[^\s@<>()[\]\\,;:\s@"]+\.[^\s@<>()[\]\\,;:\s@"]+$/;
var HOST_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
function isValidEmail(email) {
  const clean = email.trim();
  if (!clean || /[\r\n]/.test(clean) || clean.length > 254) return false;
  return EMAIL_RE.test(clean);
}
function isValidSmtpHost(host) {
  const clean = host.trim();
  if (!clean || /[\r\n\s]/.test(clean)) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) return true;
  return HOST_RE.test(clean);
}
function sanitizeHeaderText(val) {
  return val.replace(/[\r\n]+/g, " ").trim();
}
function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function sanitizeSafeLink(url) {
  const clean = url.trim();
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  return clean.replace(/javascript:/gi, "").replace(/data:/gi, "");
}
function sanitizeSmtpErrorMessage(err, secretsToRedact = []) {
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown SMTP error");
  const code = typeof err === "object" && err && "code" in err ? String(err.code || "") : "";
  const responseCode = typeof err === "object" && err && "responseCode" in err ? Number(err.responseCode || 0) : 0;
  let friendly = raw;
  if (code === "EAUTH" || responseCode === 535 || /535\b|authentication failed|invalid credentials/i.test(raw)) {
    friendly = "SMTP authentication failed (535): please verify the SMTP username and password.";
  } else if (code === "ECONNREFUSED") {
    friendly = "Connection refused by the mail server. Verify SMTP host, port, and firewall access.";
  } else if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || /timeout/i.test(raw)) {
    friendly = "SMTP connection timed out. Check host reachability, port, or increase the connection timeout.";
  } else if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    friendly = "Mail server hostname could not be resolved via DNS.";
  } else if (/CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|TLS|SSL/i.test(raw)) {
    friendly = `TLS/SSL verification error: ${raw}`;
  } else if (responseCode >= 550 && responseCode < 560) {
    friendly = `Mail server rejected recipient or sender (${responseCode}). Verify sender and recipient addresses.`;
  }
  friendly = friendly.replace(/AUTH\s+(?:PLAIN|LOGIN)\s+[A-Za-z0-9+/=]+/gi, "AUTH [REDACTED]").replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]").replace(/resetToken=[A-Za-z0-9_-]+/gi, "resetToken=[REDACTED]");
  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 3) {
      friendly = friendly.split(secret).join("[REDACTED]");
    }
  }
  return friendly.slice(0, 500);
}
function isTransientSmtpError(err) {
  const code = typeof err === "object" && err && "code" in err ? String(err.code || "") : "";
  const responseCode = typeof err === "object" && err && "responseCode" in err ? Number(err.responseCode || 0) : 0;
  if (["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ESOCKET", "EPIPE"].includes(code)) return true;
  if (responseCode >= 400 && responseCode < 500) return true;
  return false;
}
async function seedEmailSettingsAndTemplates(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (const item of EMAIL_NOTIFICATION_EVENTS) {
    const existingSetting = await db.queryOne(
      `SELECT event_key FROM email_notification_settings WHERE event_key = $1`,
      [item.eventKey]
    );
    if (!existingSetting) {
      await db.execute(
        `INSERT INTO email_notification_settings (event_key, event_name, description, is_enabled, recipient_scope, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [item.eventKey, item.eventName, item.description, item.defaultEnabled ? 1 : 0, item.recipientScope, now]
      );
    }
    const existingTpl = await db.queryOne(
      `SELECT event_key FROM email_templates WHERE event_key = $1`,
      [item.eventKey]
    );
    if (!existingTpl) {
      await db.execute(
        `INSERT INTO email_templates (event_key, subject_template, body_template, sender_name, updated_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [item.eventKey, item.subjectTemplate, item.bodyTemplate, DEFAULT_SENDER_NAME, now]
      );
    }
  }
}
function mapSmtpRowToPublic(row) {
  if (!row) {
    return {
      id: null,
      smtpHost: "",
      smtpPort: 587,
      encryption: "STARTTLS",
      smtpUsername: "",
      hasPassword: false,
      senderName: DEFAULT_SENDER_NAME,
      senderEmail: "",
      replyToEmail: "",
      connectionTimeoutSec: 15,
      validateCertificates: true,
      isEnabled: false,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
      updatedAt: null
    };
  }
  return {
    id: row.id,
    smtpHost: row.smtp_host,
    smtpPort: Number(row.smtp_port),
    encryption: row.encryption,
    smtpUsername: row.smtp_username || "",
    hasPassword: Boolean(row.smtp_password_encrypted),
    senderName: row.sender_name || DEFAULT_SENDER_NAME,
    senderEmail: row.sender_email,
    replyToEmail: row.reply_to_email || "",
    connectionTimeoutSec: Number(row.connection_timeout_sec || 15),
    validateCertificates: Boolean(row.validate_certificates),
    isEnabled: Boolean(row.is_enabled),
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestMessage: row.last_test_message,
    updatedAt: row.updated_at
  };
}
async function getPublicSmtpConfig(db) {
  const row = await db.queryOne(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  return mapSmtpRowToPublic(row);
}
function validateSmtpConfigInput(input) {
  if (!input.smtpHost || !isValidSmtpHost(input.smtpHost)) {
    return "A valid SMTP host (hostname or IPv4 address) is required.";
  }
  const port = Number(input.smtpPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return "SMTP port must be a valid integer between 1 and 65535 (e.g., 25, 465, or 587).";
  }
  if (!["NONE", "SSL_TLS", "STARTTLS"].includes(input.encryption)) {
    return "Encryption must be NONE, SSL_TLS, or STARTTLS.";
  }
  if (!input.senderName || !sanitizeHeaderText(input.senderName)) {
    return "Sender name is required.";
  }
  if (!input.senderEmail || !isValidEmail(input.senderEmail)) {
    return "A valid official Sender Email address is required.";
  }
  if (input.replyToEmail && input.replyToEmail.trim() !== "" && !isValidEmail(input.replyToEmail)) {
    return "Reply-To Email must be a valid email address.";
  }
  const timeout = Number(input.connectionTimeoutSec);
  if (!Number.isInteger(timeout) || timeout < 3 || timeout > 120) {
    return "Connection timeout must be between 3 and 120 seconds.";
  }
  return null;
}
async function saveSmtpConfig(db, input, actorUserId) {
  const validationError = validateSmtpConfigInput(input);
  if (validationError) {
    throw new Error(`VALIDATION:${validationError}`);
  }
  const existing = await db.queryOne(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let passwordEncrypted = existing?.smtp_password_encrypted ?? null;
  if (input.clearPassword) {
    passwordEncrypted = null;
  } else if (typeof input.smtpPassword === "string" && input.smtpPassword.length > 0) {
    passwordEncrypted = encryptSecret(input.smtpPassword);
  }
  const params = [
    input.smtpHost.trim(),
    Number(input.smtpPort),
    input.encryption,
    input.smtpUsername?.trim() || null,
    passwordEncrypted,
    sanitizeHeaderText(input.senderName),
    input.senderEmail.trim().toLowerCase(),
    input.replyToEmail?.trim() ? input.replyToEmail.trim().toLowerCase() : null,
    Number(input.connectionTimeoutSec),
    input.validateCertificates === false ? 0 : 1,
    input.isEnabled ? 1 : 0,
    actorUserId,
    now
  ];
  if (existing) {
    await db.execute(
      `UPDATE smtp_configurations SET
        smtp_host = $1,
        smtp_port = $2,
        encryption = $3,
        smtp_username = $4,
        smtp_password_encrypted = $5,
        sender_name = $6,
        sender_email = $7,
        reply_to_email = $8,
        connection_timeout_sec = $9,
        validate_certificates = $10,
        is_enabled = $11,
        updated_by = $12,
        updated_at = $13
       WHERE id = $14`,
      [...params, existing.id]
    );
  } else {
    await db.execute(
      `INSERT INTO smtp_configurations (
        smtp_host, smtp_port, encryption, smtp_username, smtp_password_encrypted,
        sender_name, sender_email, reply_to_email, connection_timeout_sec,
        validate_certificates, is_enabled, updated_by, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)`,
      params
    );
  }
  return getPublicSmtpConfig(db);
}
async function setSmtpEnabled(db, isEnabled, actorUserId) {
  const existing = await db.queryOne(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  if (!existing) {
    throw new Error("VALIDATION:Configure and save SMTP settings before enabling or disabling email delivery.");
  }
  await db.execute(
    `UPDATE smtp_configurations SET is_enabled = $1, updated_by = $2, updated_at = $3 WHERE id = $4`,
    [isEnabled ? 1 : 0, actorUserId, (/* @__PURE__ */ new Date()).toISOString(), existing.id]
  );
  return getPublicSmtpConfig(db);
}
async function resolveSmtpRuntime(db, overrideInput) {
  const existing = await db.queryOne(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  if (!existing && !overrideInput?.smtpHost) return null;
  let password = "";
  if (overrideInput && typeof overrideInput.smtpPassword === "string" && overrideInput.smtpPassword.length > 0) {
    password = overrideInput.smtpPassword;
  } else if (existing?.smtp_password_encrypted && !overrideInput?.clearPassword) {
    password = decryptSecret(existing.smtp_password_encrypted);
  }
  return {
    rowId: existing?.id ?? null,
    host: (overrideInput?.smtpHost ?? existing?.smtp_host ?? "").trim(),
    port: Number(overrideInput?.smtpPort ?? existing?.smtp_port ?? 587),
    encryption: overrideInput?.encryption ?? existing?.encryption ?? "STARTTLS",
    username: (overrideInput?.smtpUsername ?? existing?.smtp_username ?? "").trim(),
    password,
    senderName: sanitizeHeaderText(overrideInput?.senderName ?? existing?.sender_name ?? DEFAULT_SENDER_NAME),
    senderEmail: (overrideInput?.senderEmail ?? existing?.sender_email ?? "").trim(),
    replyToEmail: (overrideInput?.replyToEmail ?? existing?.reply_to_email ?? "").trim(),
    timeoutMs: Math.max(3e3, Math.min(12e4, Number(overrideInput?.connectionTimeoutSec ?? existing?.connection_timeout_sec ?? 15) * 1e3)),
    validateCertificates: overrideInput?.validateCertificates !== void 0 ? Boolean(overrideInput.validateCertificates) : Boolean(existing?.validate_certificates ?? 1),
    isEnabled: overrideInput?.isEnabled !== void 0 ? Boolean(overrideInput.isEnabled) : Boolean(existing?.is_enabled ?? 0)
  };
}
var customTransportFactory = null;
function buildTransporter(runtime) {
  const transportOpts = {
    host: runtime.host,
    port: runtime.port,
    secure: runtime.encryption === "SSL_TLS",
    requireTLS: runtime.encryption === "STARTTLS",
    ignoreTLS: runtime.encryption === "NONE",
    connectionTimeout: runtime.timeoutMs,
    greetingTimeout: runtime.timeoutMs,
    socketTimeout: runtime.timeoutMs,
    tls: {
      rejectUnauthorized: runtime.validateCertificates,
      minVersion: "TLSv1.2"
    },
    ...runtime.username ? {
      auth: {
        user: runtime.username,
        pass: runtime.password
      }
    } : {}
  };
  if (customTransportFactory) {
    return customTransportFactory(transportOpts);
  }
  return nodemailer.createTransport(transportOpts);
}
function interpolateTemplate(template, variables) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
    return key in variables ? variables[key] : "";
  });
}
function renderOhbEmailHtml(params) {
  const safeSender = escapeHtml(params.senderName || DEFAULT_SENDER_NAME);
  const safeSubject = escapeHtml(params.subject);
  const paragraphs = params.bodyText.split(/\n{2,}/).map((block) => {
    const lines = block.split("\n").map((line) => {
      const urlMatch = line.match(/(https?:\/\/[^\s]+)/i);
      if (urlMatch) {
        const safeUrl = sanitizeSafeLink(urlMatch[1]);
        const before = escapeHtml(line.slice(0, urlMatch.index));
        const after = escapeHtml(line.slice((urlMatch.index || 0) + urlMatch[1].length));
        return `${before}<a href="${escapeHtml(safeUrl)}" style="color:#3A99CF;font-weight:bold;text-decoration:underline;word-break:break-all;">${escapeHtml(safeUrl)}</a>${after}`;
      }
      return escapeHtml(line);
    });
    return `<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1e293b;">${lines.join("<br/>")}</p>`;
  }).join("");
  const contextMeta = [
    params.campaignYear ? `Campaign Year: ${escapeHtml(params.campaignYear)}` : "",
    params.campaignRound ? `Round: ${escapeHtml(params.campaignRound)}` : ""
  ].filter(Boolean).join(" &middot; ");
  const safeActionUrl = params.actionButtonUrl ? sanitizeSafeLink(params.actionButtonUrl) : "";
  const safeActionLabel = escapeHtml(params.actionButtonLabel || "Complete Account Setup");
  const safeLogoUrl = params.logoUrl ? sanitizeSafeLink(params.logoUrl) : "";
  const logoBadgeHtml = safeLogoUrl ? `<img src="${escapeHtml(safeLogoUrl)}" alt="Oromia Health Bureau Logo" width="40" height="40" style="display:block;width:40px;height:40px;object-fit:contain;border-radius:6px;border:1px solid #e2e8f0;background:#ffffff;" />` : `<div style="width:38px;height:38px;border-radius:6px;background-color:#485EA9;color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:13px;line-height:38px;text-align:center;border:2px solid #3A99CF;">OHB</div>`;
  const ctaHtml = safeActionUrl ? `<div style="margin:20px 0 8px 0;">
         <a href="${escapeHtml(safeActionUrl)}" style="display:inline-block;padding:12px 22px;background-color:#485EA9;color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:6px;">${safeActionLabel}</a>
       </div>` : "";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${safeSubject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F7FA;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F5F7FA;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;width:100%;background-color:#FFFFFF;border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;">
          <tr>
            <td style="height:5px;background-color:#485EA9;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="50%" style="height:5px;background-color:#485EA9;"></td>
                  <td width="35%" style="height:5px;background-color:#3A99CF;"></td>
                  <td width="15%" style="height:5px;background-color:#D29441;"></td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td width="44" valign="middle">
                    ${logoBadgeHtml}
                  </td>
                  <td valign="middle" style="padding-left:12px;">
                    <div style="font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:15px;color:#485EA9;">${safeSender}</div>
                    <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#475569;margin-top:2px;">Polio Campaign Management System (OHB-PCMS)</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          ${contextMeta ? `<tr><td style="padding:10px 24px;background-color:#F5F7FA;border-bottom:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:bold;color:#485EA9;">${contextMeta}</td></tr>` : ""}
          <tr>
            <td style="padding:24px;">
              <h1 style="margin:0 0 16px 0;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#485EA9;">${safeSubject}</h1>
              ${paragraphs}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;background-color:#F5F7FA;border-top:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#64748b;">
              <span style="color:#485EA9;font-weight:bold;">Oromia Health Bureau</span> &middot; Polio Eradication &amp; SIA Operations
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  const text = `${params.senderName || DEFAULT_SENDER_NAME}
${params.subject}

${params.bodyText}

--
Oromia Health Bureau \xB7 Polio Eradication & SIA Operations`;
  return { html, text };
}
async function testSmtpConnection(db, overrideInput) {
  const runtime = await resolveSmtpRuntime(db, overrideInput);
  const testedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (!runtime || !runtime.host) {
    return {
      ok: false,
      status: "FAILED",
      message: "SMTP host is not configured. Save or enter an SMTP host before testing.",
      testedAt
    };
  }
  if (!isValidSmtpHost(runtime.host)) {
    return {
      ok: false,
      status: "FAILED",
      message: "SMTP host format is invalid.",
      testedAt
    };
  }
  const transporter = buildTransporter(runtime);
  try {
    await transporter.verify();
    const okMsg = `Verified connection to ${runtime.host}:${runtime.port} (${runtime.encryption}).`;
    if (runtime.rowId) {
      await db.execute(
        `UPDATE smtp_configurations SET last_tested_at = $1, last_test_status = 'SUCCESS', last_test_message = $2 WHERE id = $3`,
        [testedAt, okMsg, runtime.rowId]
      );
    }
    return { ok: true, status: "SUCCESS", message: okMsg, testedAt };
  } catch (err) {
    const cleanMsg = sanitizeSmtpErrorMessage(err, [runtime.password]);
    if (runtime.rowId) {
      await db.execute(
        `UPDATE smtp_configurations SET last_tested_at = $1, last_test_status = 'FAILED', last_test_message = $2 WHERE id = $3`,
        [testedAt, cleanMsg, runtime.rowId]
      );
    }
    return { ok: false, status: "FAILED", message: cleanMsg, testedAt };
  } finally {
    try {
      transporter.close?.();
    } catch {
    }
  }
}
async function deliverSingleEmail(db, runtime, params) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const cleanRecipient = params.recipientEmail.trim().toLowerCase();
  const cleanSubject = sanitizeHeaderText(params.subject);
  const logId = await db.insertReturningId(
    `INSERT INTO email_delivery_logs (
      dedup_key, recipient_email, recipient_name, subject, notification_type,
      delivery_status, attempt_count, triggered_by_user_id, created_at
    ) VALUES ($1,$2,$3,$4,$5,'QUEUED',0,$6,$7)`,
    [
      params.dedupKey ?? null,
      cleanRecipient,
      params.recipientName ?? null,
      cleanSubject,
      params.notificationType,
      params.triggeredByUserId ?? null,
      now
    ]
  );
  if (!isValidEmail(cleanRecipient)) {
    const errMsg = "Invalid recipient email address format.";
    await db.execute(
      `UPDATE email_delivery_logs SET delivery_status = 'FAILED', error_message = $1 WHERE id = $2`,
      [errMsg, logId]
    );
    return { logId, status: "FAILED", messageId: null, errorMessage: errMsg };
  }
  const { html, text } = renderOhbEmailHtml({
    senderName: runtime.senderName,
    subject: cleanSubject,
    bodyText: params.bodyText,
    campaignYear: params.campaignYear,
    campaignRound: params.campaignRound,
    actionButtonUrl: params.actionButtonUrl,
    actionButtonLabel: params.actionButtonLabel,
    logoUrl: params.logoUrl
  });
  const maxAttempts = 3;
  let lastError = null;
  const redactions = [runtime.password, ...params.secretsToRedact || []];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const transporter = buildTransporter(runtime);
    try {
      const info = await transporter.sendMail({
        from: `"${sanitizeHeaderText(runtime.senderName)}" <${runtime.senderEmail}>`,
        to: cleanRecipient,
        ...runtime.replyToEmail ? { replyTo: runtime.replyToEmail } : {},
        subject: cleanSubject,
        text,
        html,
        dsn: {
          id: `ohb-${logId}-${attempt}`,
          return: "headers",
          notify: ["success", "failure"],
          recipient: runtime.senderEmail
        }
      });
      const accepted = Array.isArray(info.accepted) ? info.accepted.map((a) => String(a).toLowerCase()) : [];
      const rejected = Array.isArray(info.rejected) ? info.rejected.map((r) => String(r).toLowerCase()) : [];
      const serverResp = String(info.response || "").slice(0, 300);
      if (accepted.length === 0 || rejected.includes(cleanRecipient) && !accepted.includes(cleanRecipient)) {
        const rejMsg = `Recipient rejected by mail server${serverResp ? `: ${serverResp}` : "."}`;
        await db.execute(
          `UPDATE email_delivery_logs SET delivery_status = 'FAILED', attempt_count = $1, smtp_response = $2, error_message = $3 WHERE id = $4`,
          [attempt, serverResp || null, rejMsg, logId]
        );
        return { logId, status: "FAILED", messageId: info.messageId || null, errorMessage: rejMsg };
      }
      const hasDeliveryConfirmation = /\b250\s+2\.0\.0\b|\bDSN\b|delivery[- ]confirmed/i.test(serverResp);
      const finalStatus = hasDeliveryConfirmation ? "DELIVERY_CONFIRMED" : "SENT";
      const sentAt = (/* @__PURE__ */ new Date()).toISOString();
      await db.execute(
        `UPDATE email_delivery_logs SET
          delivery_status = $1,
          attempt_count = $2,
          provider_message_id = $3,
          smtp_response = $4,
          error_message = NULL,
          sent_at = $5,
          confirmed_at = $6
         WHERE id = $7`,
        [
          finalStatus,
          attempt,
          info.messageId || null,
          serverResp || null,
          sentAt,
          hasDeliveryConfirmation ? sentAt : null,
          logId
        ]
      );
      return { logId, status: finalStatus, messageId: info.messageId || null, errorMessage: null };
    } catch (err) {
      lastError = err;
      await db.execute(`UPDATE email_delivery_logs SET attempt_count = $1 WHERE id = $2`, [attempt, logId]);
      if (attempt < maxAttempts && isTransientSmtpError(err)) {
        await new Promise((r) => setTimeout(r, attempt * 350));
        continue;
      }
      break;
    } finally {
      try {
        transporter.close?.();
      } catch {
      }
    }
  }
  const cleanErr = sanitizeSmtpErrorMessage(lastError, redactions);
  await db.execute(
    `UPDATE email_delivery_logs SET delivery_status = 'FAILED', error_message = $1 WHERE id = $2`,
    [cleanErr, logId]
  );
  return { logId, status: "FAILED", messageId: null, errorMessage: cleanErr };
}
async function sendTestEmail(db, params) {
  if (!isValidEmail(params.recipientEmail)) {
    return { ok: false, status: "FAILED", logId: null, message: "Enter a valid recipient email address." };
  }
  const runtime = await resolveSmtpRuntime(db, params.overrideInput);
  if (!runtime || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return {
      ok: false,
      status: "FAILED",
      logId: null,
      message: "Configure and save a valid SMTP host and official Sender Email before sending a test email."
    };
  }
  const result = await deliverSingleEmail(db, runtime, {
    recipientEmail: params.recipientEmail,
    recipientName: params.actorName || "SMTP Test Recipient",
    subject: "OHB-PCMS SMTP Configuration Test Email",
    bodyText: `This is an automated verification email from the Oromia Health Bureau Polio Campaign Management System (OHB-PCMS).

SMTP Host: ${runtime.host}:${runtime.port} (${runtime.encryption})
Tested by: ${params.actorName || "Super Administrator"}
Timestamp: ${(/* @__PURE__ */ new Date()).toISOString()}`,
    notificationType: "TEST_EMAIL",
    triggeredByUserId: params.actorUserId
  });
  if (result.status === "FAILED") {
    return {
      ok: false,
      status: "FAILED",
      logId: result.logId,
      message: result.errorMessage || "Failed to deliver test email."
    };
  }
  return {
    ok: true,
    status: result.status,
    logId: result.logId,
    message: result.status === "DELIVERY_CONFIRMED" ? `Test email confirmed by SMTP server for ${params.recipientEmail}.` : `Test email accepted by SMTP server (status: ${result.status}) for ${params.recipientEmail}.`
  };
}
async function sendEmailNotification(db, options) {
  const runtime = await resolveSmtpRuntime(db);
  if (!runtime || !runtime.isEnabled || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return { skipped: true, reason: "SMTP_DISABLED_OR_UNCONFIGURED", sentCount: 0, failedCount: 0 };
  }
  const setting = await db.queryOne(`SELECT event_key, is_enabled, recipient_scope FROM email_notification_settings WHERE event_key = $1`, [
    options.eventKey
  ]);
  if (!setting || !setting.is_enabled) {
    return { skipped: true, reason: "EVENT_DISABLED", sentCount: 0, failedCount: 0 };
  }
  const template = await db.queryOne(`SELECT subject_template, body_template, sender_name FROM email_templates WHERE event_key = $1`, [
    options.eventKey
  ]);
  if (!template) {
    return { skipped: true, reason: "TEMPLATE_NOT_FOUND", sentCount: 0, failedCount: 0 };
  }
  let recipientList = options.recipients ?? [];
  if (recipientList.length === 0) {
    if (setting.recipient_scope === "ADMINS") {
      const rows = await db.query(
        `SELECT u.email, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND r.code IN ('SUPER_ADMIN','REGIONAL_ADMIN')`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    } else if (setting.recipient_scope === "COORDINATORS") {
      const rows = await db.query(
        `SELECT u.email, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND r.code IN ('SUPER_ADMIN','REGIONAL_ADMIN','REGIONAL_COORDINATOR','ZONE_COORDINATOR','WOREDA_ADMIN')`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    } else if (setting.recipient_scope === "ALL_ACTIVE_USERS") {
      const rows = await db.query(
        `SELECT email, full_name FROM users WHERE is_active = 1`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    }
  }
  const uniqueMap = /* @__PURE__ */ new Map();
  for (const r of recipientList) {
    const clean = r.email?.trim().toLowerCase();
    if (clean && isValidEmail(clean) && !uniqueMap.has(clean)) {
      uniqueMap.set(clean, { email: clean, name: r.name });
    }
  }
  const targets = Array.from(uniqueMap.values());
  if (targets.length === 0) {
    return { skipped: true, reason: "NO_RECIPIENTS", sentCount: 0, failedCount: 0 };
  }
  let fallbackYear = "";
  let fallbackRound = "";
  if (!options.variables?.campaign_year || !options.variables?.campaign_round) {
    const activeCamp = await db.queryOne(
      `SELECT campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
    );
    if (activeCamp) {
      fallbackYear = String(activeCamp.campaign_year);
      fallbackRound = activeCamp.round_label || `Round ${activeCamp.round_number}`;
    }
  }
  const effectiveRuntime = {
    ...runtime,
    senderName: sanitizeHeaderText(template.sender_name || runtime.senderName)
  };
  let sentCount = 0;
  let failedCount = 0;
  for (const recipient of targets) {
    const perRecipientDedup = options.dedupKey ? `${options.dedupKey}::${recipient.email}` : void 0;
    if (perRecipientDedup) {
      const alreadyLogged = await db.queryOne(
        `SELECT id FROM email_delivery_logs WHERE dedup_key = $1 AND delivery_status IN ('QUEUED','SENT','DELIVERY_CONFIRMED')`,
        [perRecipientDedup]
      );
      if (alreadyLogged) {
        continue;
      }
    }
    const vars = {
      system_name: "OHB-PCMS",
      user_name: recipient.name || recipient.email,
      campaign_year: String(options.variables?.campaign_year ?? fallbackYear),
      campaign_round: String(options.variables?.campaign_round ?? fallbackRound),
      submission_date: String(options.variables?.submission_date ?? (/* @__PURE__ */ new Date()).toISOString().slice(0, 16).replace("T", " ") + " UTC"),
      reset_link: String(options.variables?.reset_link ?? "")
    };
    if (options.variables) {
      for (const [k, v] of Object.entries(options.variables)) {
        if (v !== void 0 && v !== null) vars[k] = String(v);
      }
    }
    const subject = interpolateTemplate(template.subject_template, vars);
    const bodyText = interpolateTemplate(template.body_template, vars);
    const res = await deliverSingleEmail(db, effectiveRuntime, {
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      subject,
      bodyText,
      notificationType: options.eventKey,
      dedupKey: perRecipientDedup,
      triggeredByUserId: options.triggeredByUserId,
      campaignYear: vars.campaign_year,
      campaignRound: vars.campaign_round,
      secretsToRedact: options.secretsToRedact
    });
    if (res.status === "FAILED") failedCount++;
    else sentCount++;
  }
  return { skipped: false, sentCount, failedCount };
}
async function sendUserInvitationEmail(db, params) {
  const runtime = await resolveSmtpRuntime(db);
  if (!runtime || !runtime.isEnabled || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return {
      ok: false,
      deliveryStatus: "FAILED",
      errorMessage: "SMTP email delivery is not configured or enabled. Enable SMTP in Email Settings and click Resend Invitation.",
      logId: null
    };
  }
  const template = await db.queryOne(`SELECT subject_template, body_template, sender_name FROM email_templates WHERE event_key = 'USER_INVITATION'`);
  const defaultTpl = EMAIL_NOTIFICATION_EVENTS.find((e) => e.eventKey === "USER_INVITATION");
  const subjectTpl = template?.subject_template || defaultTpl.subjectTemplate;
  const bodyTpl = template?.body_template || defaultTpl.bodyTemplate;
  const activeCamp = await db.queryOne(
    `SELECT campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
  );
  const vars = {
    system_name: "OHB-PCMS",
    user_name: params.recipientName,
    username: params.username,
    role_name: params.roleName,
    geo_scope: params.geoScope,
    activation_link: params.activationLink,
    expires_at: params.expiresAt,
    expiration_hours: String(params.expirationHours),
    campaign_year: activeCamp ? String(activeCamp.campaign_year) : "",
    campaign_round: activeCamp ? activeCamp.round_label || `Round ${activeCamp.round_number}` : "",
    submission_date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 16).replace("T", " ") + " UTC"
  };
  const subject = interpolateTemplate(subjectTpl, vars);
  const bodyText = interpolateTemplate(bodyTpl, vars);
  let logoUrl;
  if (params.baseAppUrl) {
    const logoAsset = await db.queryOne(
      `SELECT id FROM branding_assets WHERE asset_slot IN ('primary_logo','login_logo') AND is_active = 1 LIMIT 1`
    );
    if (logoAsset) {
      logoUrl = `${params.baseAppUrl.replace(/\/$/, "")}/api/v1/branding/assets/primary_logo`;
    }
  }
  const effectiveRuntime = {
    ...runtime,
    senderName: sanitizeHeaderText(template?.sender_name || runtime.senderName)
  };
  const res = await deliverSingleEmail(db, effectiveRuntime, {
    recipientEmail: params.recipientEmail,
    recipientName: params.recipientName,
    subject,
    bodyText,
    notificationType: "USER_INVITATION",
    triggeredByUserId: params.triggeredByUserId,
    campaignYear: vars.campaign_year,
    campaignRound: vars.campaign_round,
    actionButtonUrl: params.activationLink,
    actionButtonLabel: "Activate OHB-PCMS Account & Set Password",
    logoUrl,
    secretsToRedact: params.secretsToRedact
  });
  return {
    ok: res.status !== "FAILED",
    deliveryStatus: res.status,
    errorMessage: res.errorMessage,
    logId: res.logId
  };
}

// server/services/brandingService.ts
import crypto2 from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";
var BRANDING_ASSET_SLOTS = [
  "primary_logo",
  "secondary_logo",
  "login_logo",
  "sidebar_logo",
  "footer_logo",
  "mobile_logo",
  "login_background",
  "favicon_ico",
  "favicon_png",
  "favicon_svg",
  "apple_touch_icon"
];
var OFFICIAL_OHB_BRANDING = {
  systemName: "OHB-PCMS",
  fullName: "Oromia Health Bureau \xB7 Polio Campaign Management System",
  shortName: "OHB-PCMS",
  organizationName: "Oromia Health Bureau",
  tagline: "Polio Eradication & SIA Operations",
  footerText: "Oromia Health Bureau \xB7 Polio Eradication & SIA Operations",
  contactInfo: "",
  copyrightText: "\xA9 Oromia Health Bureau",
  loginWelcomeHeading: "Sign In to OHB-PCMS",
  loginSubtitle: "Oromia Health Bureau \xB7 Polio Campaign Management System",
  loginDescription: "Real-time SIA vaccination monitoring, nOPV2/bOPV cold-chain accountability, AFP/AEFI surveillance, and security-affected settlement tracking.",
  loginFooterText: "Oromia Health Bureau \xB7 Polio Eradication & SIA Operations",
  loginAnnouncement: "",
  primaryColor: "#3A99CF",
  secondaryColor: "#485EA9",
  accentColor: "#D29441",
  sidebarBg: "#FFFFFF",
  headerBg: "#FFFFFF",
  buttonBg: "#485EA9",
  buttonTextColor: "#FFFFFF",
  dashboardBg: "#F5F7FA",
  cardBg: "#FFFFFF",
  cardBorderColor: "#E2E8F0",
  textPrimary: "#0F172A",
  textSecondary: "#475569",
  footerBg: "#FFFFFF",
  footerTextColor: "#475569",
  borderRadiusPx: 8,
  headingFont: "Arial Bold",
  bodyFont: "Arial Regular",
  logoMaxHeightPx: 40,
  showFooterBranding: true,
  headerStyle: "light",
  sidebarStyle: "light",
  buttonStyle: "solid",
  cardStyle: "bordered",
  publishedAt: null,
  updatedAt: null
};
var OFFICIAL_OHB_PRELOADER_CONFIG = {
  enabled: true,
  durationSec: 10,
  animationStyle: "opv_vaccination",
  bgStyle: "ohb_light",
  animationSize: "standard",
  showCampaignInfo: true,
  welcomeTitle: "OROMIA HEALTH BUREAU",
  welcomeSubtitle: "Polio Eradication & SIA Operations",
  vaccinationMessage: "Protecting Every Child Against Polio",
  campaignSlogan: "Together for a Polio-Free Oromia",
  updatedAt: null
};
var CONFIGURABLE_SETTINGS_SECTIONS = [
  {
    key: "campaignSettings",
    label: "Campaigns, Years, Rounds & Targets",
    category: "Settings",
    description: "Campaign years, rounds, doses/vial rules, reporting days, and planned targets"
  },
  {
    key: "users",
    label: "Users & Geographical Access",
    category: "Administration",
    description: "User directory, role governance, and geographical assignment controls"
  },
  {
    key: "importExport",
    label: "Reports, Excel/CSV Import & Export",
    category: "Reporting",
    description: "Structured PDF/XLSX/CSV reports and combined workbook ingestion"
  },
  {
    key: "auditNotifications",
    label: "Audit Log & Notifications",
    category: "Governance",
    description: "System notifications and immutable audit trail viewer"
  },
  {
    key: "earlyWarnings",
    label: "Early Warning Alerts",
    category: "Operations",
    description: "Automated early warning alerts and coordinator acknowledgements"
  },
  {
    key: "dailyReports",
    label: "Daily Reporting",
    category: "Operations",
    description: "Daily woreda and settlement reporting workflow"
  },
  {
    key: "vaccines",
    label: "Vaccine Management",
    category: "Operations",
    description: "nOPV2 & bOPV cold-chain accountability and wastage monitoring"
  },
  {
    key: "securityAreas",
    label: "Security-Affected Areas",
    category: "Operations",
    description: "Security-affected settlement accessibility and unreached population tracking"
  },
  {
    key: "surveillance",
    label: "Surveillance (AFP / AEFI)",
    category: "Operations",
    description: "Acute Flaccid Paralysis and AEFI alert registry"
  },
  {
    key: "zeroDose",
    label: "Zero-Dose & Under-Vaccinated",
    category: "Operations",
    description: "Zero-dose and under-vaccinated child identification and linkage"
  },
  {
    key: "teamsAndSocMob",
    label: "Teams & Social Mobilization",
    category: "Operations",
    description: "Vaccination team deployment and caregiver outreach metrics"
  }
];
function getBrandingUploadDir() {
  const dir = path3.resolve(process.cwd(), process.env.UPLOAD_DIR || "./uploads", "branding");
  if (!fs3.existsSync(dir)) {
    fs3.mkdirSync(dir, { recursive: true });
  }
  return dir;
}
function resolveSafeBrandingAssetPath(relativePath) {
  const baseDir = getBrandingUploadDir();
  const cleanRel = relativePath.replace(/^[/\\]+/, "");
  const resolved = path3.resolve(baseDir, path3.basename(cleanRel));
  if (!resolved.startsWith(baseDir + path3.sep) && resolved !== baseDir) {
    return null;
  }
  return resolved;
}
function isValidHexColor(val) {
  return typeof val === "string" && /^#[0-9A-Fa-f]{6}$/.test(val.trim());
}
function sanitizeHexColor(val, fallback) {
  return isValidHexColor(val) ? val.trim().toUpperCase() : fallback;
}
function sanitizeText(val, fallback, maxLen = 240) {
  if (typeof val !== "string") return fallback;
  return val.trim().slice(0, maxLen);
}
function sanitizePreloaderConfig(raw, fallback = OFFICIAL_OHB_PRELOADER_CONFIG) {
  const input = raw && typeof raw === "object" ? raw : {};
  const rawDuration = Number(input.durationSec ?? fallback.durationSec);
  const durationSec = Number.isFinite(rawDuration) ? Math.min(30, Math.max(3, Math.round(rawDuration))) : OFFICIAL_OHB_PRELOADER_CONFIG.durationSec;
  const animationStyle = ["opv_vaccination", "child_immunization", "community_outreach"].includes(
    String(input.animationStyle)
  ) ? String(input.animationStyle) : fallback.animationStyle;
  const bgStyle = ["ohb_light", "soft_sky", "clean_white"].includes(String(input.bgStyle)) ? String(input.bgStyle) : fallback.bgStyle;
  const animationSize = ["compact", "standard", "large"].includes(String(input.animationSize)) ? String(input.animationSize) : fallback.animationSize;
  return {
    enabled: input.enabled == null ? fallback.enabled : Boolean(input.enabled),
    durationSec,
    animationStyle,
    bgStyle,
    animationSize,
    showCampaignInfo: input.showCampaignInfo == null ? fallback.showCampaignInfo : Boolean(input.showCampaignInfo),
    welcomeTitle: sanitizeText(input.welcomeTitle, fallback.welcomeTitle, 120) || OFFICIAL_OHB_PRELOADER_CONFIG.welcomeTitle,
    welcomeSubtitle: sanitizeText(input.welcomeSubtitle, fallback.welcomeSubtitle, 160) || OFFICIAL_OHB_PRELOADER_CONFIG.welcomeSubtitle,
    vaccinationMessage: sanitizeText(input.vaccinationMessage, fallback.vaccinationMessage, 160) || OFFICIAL_OHB_PRELOADER_CONFIG.vaccinationMessage,
    campaignSlogan: sanitizeText(input.campaignSlogan, fallback.campaignSlogan, 160) || OFFICIAL_OHB_PRELOADER_CONFIG.campaignSlogan,
    updatedAt: fallback.updatedAt
  };
}
async function getPreloaderConfig(db) {
  const row = await db.queryOne(
    `SELECT value_json, updated_at FROM system_settings WHERE key = 'preloader_config'`
  );
  if (!row) return { ...OFFICIAL_OHB_PRELOADER_CONFIG };
  try {
    const parsed = JSON.parse(row.value_json);
    const sanitized = sanitizePreloaderConfig(parsed, OFFICIAL_OHB_PRELOADER_CONFIG);
    return {
      ...sanitized,
      updatedAt: row.updated_at ? String(row.updated_at) : sanitized.updatedAt
    };
  } catch {
    return { ...OFFICIAL_OHB_PRELOADER_CONFIG };
  }
}
async function savePreloaderConfig(db, actorId, raw) {
  const current = await getPreloaderConfig(db);
  const sanitized = sanitizePreloaderConfig(raw, current);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const payloadToStore = {
    ...sanitized,
    updatedAt: now
  };
  const existing = await db.queryOne(
    `SELECT key FROM system_settings WHERE key = 'preloader_config'`
  );
  if (existing) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'preloader_config'`,
      [JSON.stringify(payloadToStore), actorId, now]
    );
  } else {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
       VALUES ('preloader_config', $1, $2, $3, $4)`,
      [
        JSON.stringify(payloadToStore),
        "Animated 10-second OHB polio vaccination preloader configuration",
        actorId,
        now
      ]
    );
  }
  return payloadToStore;
}
function validateAndSanitizeImageUpload(buffer, originalName, slot) {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: "Uploaded file is empty." };
  }
  if (buffer.length > 5 * 1024 * 1024) {
    return { ok: false, error: "File size exceeds 5 MB maximum limit." };
  }
  const ext = path3.extname(originalName).toLowerCase();
  const isFaviconIcoSlot = slot === "favicon_ico";
  const allowedExts = isFaviconIcoSlot ? [".ico", ".png", ".svg"] : [".png", ".svg", ".jpg", ".jpeg", ".webp"];
  if (!allowedExts.includes(ext)) {
    return { ok: false, error: `Unsupported file extension "${ext}". Allowed: ${allowedExts.join(", ")}` };
  }
  if (buffer.length >= 24 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10) {
    const widthPx = buffer.readUInt32BE(16);
    const heightPx = buffer.readUInt32BE(20);
    return { ok: true, buffer, mimeType: "image/png", ext: ".png", widthPx, heightPx };
  }
  if (buffer.length >= 4 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) {
    return { ok: true, buffer, mimeType: "image/jpeg", ext: ext === ".jpeg" ? ".jpeg" : ".jpg", widthPx: null, heightPx: null };
  }
  if (buffer.length >= 16 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return { ok: true, buffer, mimeType: "image/webp", ext: ".webp", widthPx: null, heightPx: null };
  }
  if (buffer.length >= 6 && buffer[0] === 0 && buffer[1] === 0 && buffer[2] === 1 && buffer[3] === 0) {
    const w = buffer[6] === 0 ? 256 : buffer[6];
    const h = buffer[7] === 0 ? 256 : buffer[7];
    return { ok: true, buffer, mimeType: "image/x-icon", ext: ".ico", widthPx: w || null, heightPx: h || null };
  }
  if (ext === ".svg") {
    const rawSvg = buffer.toString("utf8").trim();
    if (!/<svg[\s>]/i.test(rawSvg) || !/<\/svg>/i.test(rawSvg)) {
      return { ok: false, error: "Invalid SVG markup: missing <svg> root element." };
    }
    const sanitized = rawSvg.replace(/<\?php[\s\S]*?\?>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "").replace(/<iframe[\s\S]*?<\/iframe>/gi, "").replace(/<object[\s\S]*?<\/object>/gi, "").replace(/<embed[\s\S]*?>/gi, "").replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "").replace(/(href|xlink:href|src)\s*=\s*["']\s*javascript:[^"']*["']/gi, "");
    const vbMatch = sanitized.match(/viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
    const widthPx = vbMatch ? Math.round(Number(vbMatch[1])) : null;
    const heightPx = vbMatch ? Math.round(Number(vbMatch[2])) : null;
    return {
      ok: true,
      buffer: Buffer.from(sanitized, "utf8"),
      mimeType: "image/svg+xml",
      ext: ".svg",
      widthPx: widthPx && Number.isFinite(widthPx) ? widthPx : null,
      heightPx: heightPx && Number.isFinite(heightPx) ? heightPx : null
    };
  }
  return { ok: false, error: "File contents do not match an allowed image signature (PNG, SVG, JPG, WEBP, or ICO)." };
}
async function seedBrandingAndVisibilityDefaults(db) {
  const existing = await db.queryOne(`SELECT id FROM branding_settings WHERE id = 1`);
  if (!existing) {
    await db.execute(
      `INSERT INTO branding_settings (
        id, system_name, full_name, short_name, organization_name, tagline, footer_text,
        contact_info, copyright_text, login_welcome_heading, login_subtitle, login_description,
        login_footer_text, login_announcement, primary_color, secondary_color, accent_color,
        sidebar_bg, header_bg, button_bg, button_text_color, dashboard_bg, card_bg, card_border_color,
        text_primary, text_secondary, footer_bg, footer_text_color, border_radius_px,
        heading_font, body_font, logo_max_height_px, show_footer_branding,
        header_style, sidebar_style, button_style, card_style
      ) VALUES (
        1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, 1,
        $32, $33, $34, $35
      )`,
      [
        OFFICIAL_OHB_BRANDING.systemName,
        OFFICIAL_OHB_BRANDING.fullName,
        OFFICIAL_OHB_BRANDING.shortName,
        OFFICIAL_OHB_BRANDING.organizationName,
        OFFICIAL_OHB_BRANDING.tagline,
        OFFICIAL_OHB_BRANDING.footerText,
        OFFICIAL_OHB_BRANDING.contactInfo,
        OFFICIAL_OHB_BRANDING.copyrightText,
        OFFICIAL_OHB_BRANDING.loginWelcomeHeading,
        OFFICIAL_OHB_BRANDING.loginSubtitle,
        OFFICIAL_OHB_BRANDING.loginDescription,
        OFFICIAL_OHB_BRANDING.loginFooterText,
        OFFICIAL_OHB_BRANDING.loginAnnouncement,
        OFFICIAL_OHB_BRANDING.primaryColor,
        OFFICIAL_OHB_BRANDING.secondaryColor,
        OFFICIAL_OHB_BRANDING.accentColor,
        OFFICIAL_OHB_BRANDING.sidebarBg,
        OFFICIAL_OHB_BRANDING.headerBg,
        OFFICIAL_OHB_BRANDING.buttonBg,
        OFFICIAL_OHB_BRANDING.buttonTextColor,
        OFFICIAL_OHB_BRANDING.dashboardBg,
        OFFICIAL_OHB_BRANDING.cardBg,
        OFFICIAL_OHB_BRANDING.cardBorderColor,
        OFFICIAL_OHB_BRANDING.textPrimary,
        OFFICIAL_OHB_BRANDING.textSecondary,
        OFFICIAL_OHB_BRANDING.footerBg,
        OFFICIAL_OHB_BRANDING.footerTextColor,
        OFFICIAL_OHB_BRANDING.borderRadiusPx,
        OFFICIAL_OHB_BRANDING.headingFont,
        OFFICIAL_OHB_BRANDING.bodyFont,
        OFFICIAL_OHB_BRANDING.logoMaxHeightPx,
        OFFICIAL_OHB_BRANDING.headerStyle,
        OFFICIAL_OHB_BRANDING.sidebarStyle,
        OFFICIAL_OHB_BRANDING.buttonStyle,
        OFFICIAL_OHB_BRANDING.cardStyle
      ]
    );
  }
  const roles = await db.query(`SELECT code FROM roles`);
  for (const r of roles) {
    for (const s of CONFIGURABLE_SETTINGS_SECTIONS) {
      const exists = await db.queryOne(
        `SELECT id FROM role_settings_visibility WHERE role_code = $1 AND section_key = $2`,
        [r.code, s.key]
      );
      if (!exists) {
        await db.execute(
          `INSERT INTO role_settings_visibility (role_code, section_key, is_visible) VALUES ($1, $2, 1)`,
          [r.code, s.key]
        );
      }
    }
  }
  const existingPreloader = await db.queryOne(
    `SELECT key FROM system_settings WHERE key = 'preloader_config'`
  );
  if (!existingPreloader) {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_at)
       VALUES ('preloader_config', $1, $2, $3)`,
      [
        JSON.stringify(OFFICIAL_OHB_PRELOADER_CONFIG),
        "Animated 10-second OHB polio vaccination preloader configuration",
        (/* @__PURE__ */ new Date()).toISOString()
      ]
    );
  }
}
function mapBrandingRow(row) {
  if (!row) return { ...OFFICIAL_OHB_BRANDING };
  return {
    systemName: String(row.system_name || OFFICIAL_OHB_BRANDING.systemName),
    fullName: String(row.full_name || OFFICIAL_OHB_BRANDING.fullName),
    shortName: String(row.short_name || OFFICIAL_OHB_BRANDING.shortName),
    organizationName: String(row.organization_name || OFFICIAL_OHB_BRANDING.organizationName),
    tagline: String(row.tagline || OFFICIAL_OHB_BRANDING.tagline),
    footerText: String(row.footer_text || OFFICIAL_OHB_BRANDING.footerText),
    contactInfo: String(row.contact_info || ""),
    copyrightText: String(row.copyright_text || OFFICIAL_OHB_BRANDING.copyrightText),
    loginWelcomeHeading: String(row.login_welcome_heading || OFFICIAL_OHB_BRANDING.loginWelcomeHeading),
    loginSubtitle: String(row.login_subtitle || OFFICIAL_OHB_BRANDING.loginSubtitle),
    loginDescription: String(row.login_description || OFFICIAL_OHB_BRANDING.loginDescription),
    loginFooterText: String(row.login_footer_text || OFFICIAL_OHB_BRANDING.loginFooterText),
    loginAnnouncement: String(row.login_announcement || ""),
    primaryColor: String(row.primary_color || OFFICIAL_OHB_BRANDING.primaryColor),
    secondaryColor: String(row.secondary_color || OFFICIAL_OHB_BRANDING.secondaryColor),
    accentColor: String(row.accent_color || OFFICIAL_OHB_BRANDING.accentColor),
    sidebarBg: String(row.sidebar_bg || OFFICIAL_OHB_BRANDING.sidebarBg),
    headerBg: String(row.header_bg || OFFICIAL_OHB_BRANDING.headerBg),
    buttonBg: String(row.button_bg || OFFICIAL_OHB_BRANDING.buttonBg),
    buttonTextColor: String(row.button_text_color || OFFICIAL_OHB_BRANDING.buttonTextColor),
    dashboardBg: String(row.dashboard_bg || OFFICIAL_OHB_BRANDING.dashboardBg),
    cardBg: String(row.card_bg || OFFICIAL_OHB_BRANDING.cardBg),
    cardBorderColor: String(row.card_border_color || OFFICIAL_OHB_BRANDING.cardBorderColor),
    textPrimary: String(row.text_primary || OFFICIAL_OHB_BRANDING.textPrimary),
    textSecondary: String(row.text_secondary || OFFICIAL_OHB_BRANDING.textSecondary),
    footerBg: String(row.footer_bg || OFFICIAL_OHB_BRANDING.footerBg),
    footerTextColor: String(row.footer_text_color || OFFICIAL_OHB_BRANDING.footerTextColor),
    borderRadiusPx: Number(row.border_radius_px ?? OFFICIAL_OHB_BRANDING.borderRadiusPx),
    headingFont: String(row.heading_font || OFFICIAL_OHB_BRANDING.headingFont),
    bodyFont: String(row.body_font || OFFICIAL_OHB_BRANDING.bodyFont),
    logoMaxHeightPx: Number(row.logo_max_height_px ?? OFFICIAL_OHB_BRANDING.logoMaxHeightPx),
    showFooterBranding: row.show_footer_branding == null ? true : Boolean(row.show_footer_branding),
    headerStyle: String(row.header_style || OFFICIAL_OHB_BRANDING.headerStyle),
    sidebarStyle: String(row.sidebar_style || OFFICIAL_OHB_BRANDING.sidebarStyle),
    buttonStyle: String(row.button_style || OFFICIAL_OHB_BRANDING.buttonStyle),
    cardStyle: String(row.card_style || OFFICIAL_OHB_BRANDING.cardStyle),
    publishedAt: row.published_at ? String(row.published_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null
  };
}
async function getActiveCampaignPublicSummary(db) {
  const settingRow = await db.queryOne(
    `SELECT value_json FROM system_settings WHERE key = 'active_campaign_selection'`
  );
  let targetCampaignId = null;
  if (settingRow) {
    try {
      const parsed = JSON.parse(settingRow.value_json);
      if (parsed.campaignId) targetCampaignId = Number(parsed.campaignId);
    } catch {
    }
  }
  let row = null;
  if (targetCampaignId) {
    row = await db.queryOne(
      `SELECT c.id, c.code, c.name, c.campaign_year, c.round_number,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.status, c.status) AS effective_status
       FROM campaigns c
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       WHERE c.id = $1`,
      [targetCampaignId]
    );
  }
  if (!row) {
    row = await db.queryOne(
      `SELECT c.id, c.code, c.name, c.campaign_year, c.round_number,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.status, c.status) AS effective_status
       FROM campaigns c
       LEFT JOIN campaign_years cy ON cy.id = c.campaign_year_id OR cy.year = c.campaign_year
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       ORDER BY COALESCE(cy.is_default, 0) DESC, c.campaign_year DESC,
                CASE WHEN c.status = 'ACTIVE' THEN 0 ELSE 1 END ASC, c.round_number ASC
       LIMIT 1`
    );
  }
  if (!row) {
    return {
      campaignId: null,
      campaignYear: null,
      roundNumber: null,
      roundLabel: null,
      code: null,
      name: null,
      status: null
    };
  }
  return {
    campaignId: Number(row.id),
    campaignYear: Number(row.campaign_year),
    roundNumber: Number(row.round_number),
    roundLabel: String(row.effective_round_label || `Round ${row.round_number}`),
    code: String(row.code),
    name: String(row.name),
    status: String(row.effective_status)
  };
}
async function getActiveBrandingBundle(db) {
  const row = await db.queryOne(`SELECT * FROM branding_settings WHERE id = 1`);
  const settings = mapBrandingRow(row);
  const assetRows = await db.query(
    `SELECT * FROM branding_assets WHERE is_active = 1`
  );
  const assets = {};
  for (const a of assetRows) {
    const slot = String(a.asset_slot);
    const diskPath = resolveSafeBrandingAssetPath(String(a.relative_path || a.stored_filename));
    if (!diskPath || !fs3.existsSync(diskPath)) continue;
    const ver = encodeURIComponent(String(a.checksum_sha256 || "").slice(0, 10) || String(a.updated_at || "1"));
    assets[slot] = {
      slot,
      url: `/api/v1/branding/assets/${slot}?v=${ver}`,
      originalFilename: String(a.original_filename),
      mimeType: String(a.mime_type),
      fileSizeBytes: Number(a.file_size_bytes || 0),
      widthPx: a.width_px != null ? Number(a.width_px) : null,
      heightPx: a.height_px != null ? Number(a.height_px) : null,
      checksumSha256: String(a.checksum_sha256),
      updatedAt: String(a.updated_at)
    };
  }
  const activeCampaign = await getActiveCampaignPublicSummary(db);
  const preloader = await getPreloaderConfig(db);
  return {
    settings,
    assets,
    activeCampaign,
    preloader,
    defaults: OFFICIAL_OHB_BRANDING,
    preloaderDefaults: OFFICIAL_OHB_PRELOADER_CONFIG
  };
}
async function getVisibleSettingsForRole(db, roleCode) {
  if (roleCode === "SUPER_ADMIN") {
    return [
      ...CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key),
      "brandingSettings",
      "emailSettings",
      "systemAdmin"
    ];
  }
  const rows = await db.query(
    `SELECT section_key, is_visible FROM role_settings_visibility WHERE role_code = $1`,
    [roleCode]
  );
  if (rows.length === 0) {
    return CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key);
  }
  const hiddenSet = new Set(rows.filter((r) => !r.is_visible).map((r) => r.section_key));
  return CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key).filter((k) => !hiddenSet.has(k));
}
function sha256Buffer(buf) {
  return crypto2.createHash("sha256").update(buf).digest("hex");
}

// server/services/adminStructureService.ts
import crypto3 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
var NEW_OROMIA_CSV_FILENAME = "Oromia_Aligned_All_In_One_2026_d7909365.csv";
function splitCsvLine(line) {
  const parts = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur.trim());
  return parts;
}
function resolveBundledNewStructureCsvPath() {
  const candidates = [
    path4.resolve(process.cwd(), "public", "assets", "aistudio", NEW_OROMIA_CSV_FILENAME),
    path4.resolve(process.cwd(), "dist", "assets", "aistudio", NEW_OROMIA_CSV_FILENAME)
  ];
  for (const candidate of candidates) {
    if (fs4.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}
async function getAdminStructurePerspective(db) {
  const row = await db.queryOne(
    `SELECT value_json, updated_at FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  if (!row) return { perspective: "OLD", updatedAt: null };
  try {
    const parsed = JSON.parse(row.value_json);
    return {
      perspective: String(parsed?.perspective || "").toUpperCase() === "NEW" ? "NEW" : "OLD",
      updatedAt: row.updated_at || null
    };
  } catch {
    return { perspective: "OLD", updatedAt: row.updated_at || null };
  }
}
async function setAdminStructurePerspective(db, perspective, actorId) {
  const normalized = perspective === "NEW" ? "NEW" : "OLD";
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const payload = JSON.stringify({ perspective: normalized });
  const existing = await db.queryOne(
    `SELECT key FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  if (existing) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'admin_structure_perspective'`,
      [payload, actorId, now]
    );
  } else {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
       VALUES ('admin_structure_perspective', $1, 'Active administrative structure perspective (OLD or NEW)', $2, $3)`,
      [payload, actorId, now]
    );
  }
  return { perspective: normalized, updatedAt: now };
}
function parseAndValidateAdminStructureCsv(rawText, fileName = NEW_OROMIA_CSV_FILENAME) {
  const cleanText = rawText.replace(/^\uFEFF/, "");
  const checksumSha256 = crypto3.createHash("sha256").update(cleanText, "utf8").digest("hex");
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return {
      ok: false,
      fileName,
      checksumSha256,
      totalRows: 0,
      validRows: 0,
      duplicateRows: 0,
      errorRows: 1,
      uniqueZonesCount: 0,
      uniqueAdministrationsCount: 0,
      uniqueAdminFullNamesCount: 0,
      uniqueWoredasCount: 0,
      duplicateWoredaNamesAcrossGroupings: [],
      errors: [{ rowNumber: 1, reason: "CSV file must include a header row and at least one administrative unit row." }],
      rows: []
    };
  }
  const header = splitCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, "").trim());
  const expectedHeaders = ["Zone / Town / City", "Administration", "Administration (Full Name)", "Woreda"];
  const headerIdx = {
    zoneTownCity: header.findIndex((h) => h.toLowerCase() === expectedHeaders[0].toLowerCase()),
    administration: header.findIndex((h) => h.toLowerCase() === expectedHeaders[1].toLowerCase()),
    administrationFullName: header.findIndex((h) => h.toLowerCase() === expectedHeaders[2].toLowerCase()),
    woredaName: header.findIndex((h) => h.toLowerCase() === expectedHeaders[3].toLowerCase())
  };
  if (header.length !== 4 || headerIdx.zoneTownCity < 0 || headerIdx.administration < 0 || headerIdx.administrationFullName < 0 || headerIdx.woredaName < 0) {
    return {
      ok: false,
      fileName,
      checksumSha256,
      totalRows: lines.length - 1,
      validRows: 0,
      duplicateRows: 0,
      errorRows: 1,
      uniqueZonesCount: 0,
      uniqueAdministrationsCount: 0,
      uniqueAdminFullNamesCount: 0,
      uniqueWoredasCount: 0,
      duplicateWoredaNamesAcrossGroupings: [],
      errors: [
        {
          rowNumber: 1,
          reason: `Invalid CSV header. Expected exact 4 columns: "${expectedHeaders.join('", "')}". Got: "${header.join('", "')}"`
        }
      ],
      rows: []
    };
  }
  const rows = [];
  const errors = [];
  const seenTuple = /* @__PURE__ */ new Set();
  let duplicateRows = 0;
  for (let i = 1; i < lines.length; i++) {
    const rowNumber = i + 1;
    const cols = splitCsvLine(lines[i]);
    if (cols.length !== 4) {
      errors.push({ rowNumber, reason: `Expected 4 columns, found ${cols.length}.`, raw: lines[i] });
      continue;
    }
    const zoneTownCity = cols[headerIdx.zoneTownCity];
    const administration = cols[headerIdx.administration];
    const administrationFullName = cols[headerIdx.administrationFullName];
    const woredaName = cols[headerIdx.woredaName];
    if (!zoneTownCity || !administration || !administrationFullName || !woredaName) {
      errors.push({ rowNumber, reason: "One or more required columns are blank.", raw: lines[i] });
      continue;
    }
    const tupleKey = `${zoneTownCity}|||${administration}|||${woredaName}`;
    if (seenTuple.has(tupleKey)) {
      duplicateRows++;
      errors.push({
        rowNumber,
        reason: `Exact duplicate record for (${zoneTownCity} / ${administration} / ${woredaName}).`
      });
      continue;
    }
    seenTuple.add(tupleKey);
    rows.push({
      rowNumber,
      zoneTownCity,
      administration,
      administrationFullName,
      woredaName
    });
  }
  const zoneSet = new Set(rows.map((r) => r.zoneTownCity));
  const adminSet = new Set(rows.map((r) => r.administration));
  const adminFullSet = new Set(rows.map((r) => r.administrationFullName));
  const woredaMap = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const arr = woredaMap.get(r.woredaName) ?? [];
    arr.push({
      rowNumber: r.rowNumber,
      zoneTownCity: r.zoneTownCity,
      administration: r.administration,
      administrationFullName: r.administrationFullName
    });
    woredaMap.set(r.woredaName, arr);
  }
  const duplicateWoredaNamesAcrossGroupings = Array.from(woredaMap.entries()).filter(([, list]) => list.length > 1).map(([woredaName, occurrences]) => ({ woredaName, occurrences }));
  return {
    ok: errors.length === 0 && rows.length > 0,
    fileName,
    checksumSha256,
    totalRows: lines.length - 1,
    validRows: rows.length,
    duplicateRows,
    errorRows: errors.length,
    uniqueZonesCount: zoneSet.size,
    uniqueAdministrationsCount: adminSet.size,
    uniqueAdminFullNamesCount: adminFullSet.size,
    uniqueWoredasCount: woredaMap.size,
    duplicateWoredaNamesAcrossGroupings,
    errors,
    rows
  };
}
async function ensureAdministrativeStructuresSeeded(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const perspectiveRow = await db.queryOne(
    `SELECT key FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  if (!perspectiveRow) {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_at)
       VALUES ('admin_structure_perspective', $1, 'Active administrative structure perspective (OLD or NEW)', $2)`,
      [JSON.stringify({ perspective: "OLD" }), now]
    );
  }
  const oldRows = await db.query(
    `SELECT z.id AS zone_id, z.name AS zone_name, w.id AS woreda_id, w.name AS woreda_name, w.display_order
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     WHERE w.is_active = 1 AND z.is_active = 1
     ORDER BY z.name, COALESCE(w.display_order, 9999), w.name`
  );
  const oldChecksum = crypto3.createHash("sha256").update(oldRows.map((r) => `${r.zone_id}|${r.zone_name}|${r.woreda_id}|${r.woreda_name}`).join("\n"), "utf8").digest("hex");
  const oldVersion = `OLD-${oldRows.length}`;
  let oldStruct = await db.queryOne(
    `SELECT id, version, source_checksum FROM administrative_structures WHERE code = 'OLD_OROMIA'`
  );
  if (!oldStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, version, source_checksum, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('OLD_OROMIA', 'Old Oromia Administrative Structure', 'Preserved historical Oromia Zones, Town/City Administrations, and Woredas linked to existing campaign records.', $1, $2, 1, 1, $3, $3)`,
      [oldVersion, oldChecksum, now]
    );
    oldStruct = { id, version: oldVersion, source_checksum: oldChecksum };
  } else if (oldStruct.version !== oldVersion || oldStruct.source_checksum !== oldChecksum) {
    await db.execute(
      `UPDATE administrative_structures SET version = $1, source_checksum = $2, updated_at = $3 WHERE id = $4`,
      [oldVersion, oldChecksum, now, oldStruct.id]
    );
  }
  const oldUnitCount = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM administrative_structure_units WHERE structure_id = $1`,
    [oldStruct.id]
  );
  if (Number(oldUnitCount?.cnt || 0) === 0 && oldRows.length > 0) {
    await db.transaction(async (tx) => {
      let order = 1;
      for (const row of oldRows) {
        await tx.execute(
          `INSERT INTO administrative_structure_units (
            structure_id, zone_town_city, administration, administration_full_name, woreda_name,
            old_zone_id, old_woreda_id, display_order, is_active, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9)`,
          [
            oldStruct.id,
            row.zone_name,
            row.zone_name,
            row.zone_name,
            row.woreda_name,
            row.zone_id,
            row.woreda_id,
            row.display_order ?? order,
            now
          ]
        );
        order++;
      }
    });
  }
  let newStruct = await db.queryOne(
    `SELECT id, version, source_checksum FROM administrative_structures WHERE code = 'NEW_OROMIA'`
  );
  if (!newStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, version, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('NEW_OROMIA', 'New Oromia Administrative Structure', 'Aligned 2026 Oromia administrative hierarchy (Zone / Town / City, Administration, Administration Full Name, and 276 Woreda records).', '2026.1', 0, 1, $1, $1)`,
      [now]
    );
    newStruct = { id, version: "2026.1", source_checksum: null };
  }
  const newUnitCount = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM administrative_structure_units WHERE structure_id = $1`,
    [newStruct.id]
  );
  const csvPath = resolveBundledNewStructureCsvPath();
  if (fs4.existsSync(csvPath)) {
    const rawCsv = fs4.readFileSync(csvPath, "utf8");
    const report = parseAndValidateAdminStructureCsv(rawCsv, NEW_OROMIA_CSV_FILENAME);
    if (report.ok) {
      const latestCompletedImport = await db.queryOne(
        `SELECT file_name, file_checksum_sha256, imported_rows
         FROM administrative_import_history
         WHERE structure_id = $1 AND status = 'COMPLETED'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [newStruct.id]
      );
      const currentCount = Number(newUnitCount?.cnt || 0);
      const isCustomImport = latestCompletedImport != null && latestCompletedImport.file_name !== NEW_OROMIA_CSV_FILENAME;
      const needsBundledSync = currentCount === 0 || !latestCompletedImport || !isCustomImport && (latestCompletedImport.file_checksum_sha256 !== report.checksumSha256 || currentCount !== report.validRows);
      if (needsBundledSync) {
        await importNewStructureFromCsv(db, rawCsv, NEW_OROMIA_CSV_FILENAME, null);
      } else if (!newStruct.source_checksum || !newStruct.version) {
        await db.execute(
          `UPDATE administrative_structures SET version = COALESCE(NULLIF(version, ''), '2026.1'), source_checksum = COALESCE(source_checksum, $1), updated_at = $2 WHERE id = $3`,
          [latestCompletedImport.file_checksum_sha256, now, newStruct.id]
        );
      }
    }
  }
}
async function importNewStructureFromCsv(db, rawCsv, fileName, actorUserId) {
  const report = parseAndValidateAdminStructureCsv(rawCsv, fileName);
  const { rows, ...summary } = report;
  let newStruct = await db.queryOne(
    `SELECT id FROM administrative_structures WHERE code = 'NEW_OROMIA'`
  );
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!newStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('NEW_OROMIA', 'New Oromia Administrative Structure', 'Aligned 2026 Oromia administrative hierarchy (Zone / Town / City, Administration, Administration Full Name, and 276 Woreda records).', 0, 1, $1, $1)`,
      [now]
    );
    newStruct = { id };
  }
  if (!report.ok) {
    const failId = await db.insertReturningId(
      `INSERT INTO administrative_import_history (
        structure_id, file_name, file_checksum_sha256, total_rows, valid_rows,
        duplicate_rows, error_rows, imported_rows, status, validation_summary_json, imported_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'FAILED', $8, $9, $10)`,
      [
        newStruct.id,
        fileName,
        report.checksumSha256,
        report.totalRows,
        report.validRows,
        report.duplicateRows,
        report.errorRows,
        JSON.stringify(summary),
        actorUserId,
        now
      ]
    );
    return {
      validation: summary,
      importedCount: 0,
      preservedMappingsCount: 0,
      importHistoryId: failId
    };
  }
  const existingMappings = await db.query(
    `SELECT u.zone_town_city, u.administration, u.woreda_name,
            m.old_woreda_id, m.mapping_status, m.notes, m.mapped_by
     FROM administrative_unit_mappings m
     JOIN administrative_structure_units u ON u.id = m.new_unit_id
     WHERE u.structure_id = $1`,
    [newStruct.id]
  );
  const savedMappingByKey = /* @__PURE__ */ new Map();
  for (const em of existingMappings) {
    savedMappingByKey.set(`${em.zone_town_city}|||${em.administration}|||${em.woreda_name}`, em);
  }
  let preservedMappingsCount = 0;
  let importHistoryId = 0;
  await db.transaction(async (tx) => {
    await tx.execute(`DELETE FROM administrative_structure_units WHERE structure_id = $1`, [newStruct.id]);
    let order = 1;
    for (const r of rows) {
      const unitId = await tx.insertReturningId(
        `INSERT INTO administrative_structure_units (
          structure_id, zone_town_city, administration, administration_full_name, woreda_name,
          display_order, is_active, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)`,
        [
          newStruct.id,
          r.zoneTownCity,
          r.administration,
          r.administrationFullName,
          r.woredaName,
          order++,
          now
        ]
      );
      const prevMap = savedMappingByKey.get(`${r.zoneTownCity}|||${r.administration}|||${r.woredaName}`);
      if (prevMap) {
        await tx.execute(
          `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, notes, mapped_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6)`,
          [unitId, prevMap.old_woreda_id, prevMap.mapping_status, prevMap.notes, prevMap.mapped_by, now]
        );
        if (prevMap.mapping_status === "CONFIRMED") preservedMappingsCount++;
      } else {
        await tx.execute(
          `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, created_at, updated_at)
           VALUES ($1, NULL, 'UNMAPPED', $2, $2)`,
          [unitId, now]
        );
      }
    }
    const versionLabel = fileName === NEW_OROMIA_CSV_FILENAME ? `2026.${rows.length}` : `CUSTOM-${rows.length}`;
    await tx.execute(
      `UPDATE administrative_structures SET version = $1, source_checksum = $2, updated_at = $3 WHERE id = $4`,
      [versionLabel, report.checksumSha256, now, newStruct.id]
    );
    importHistoryId = await tx.insertReturningId(
      `INSERT INTO administrative_import_history (
        structure_id, file_name, file_checksum_sha256, total_rows, valid_rows,
        duplicate_rows, error_rows, imported_rows, status, validation_summary_json, imported_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'COMPLETED', $9, $10, $11)`,
      [
        newStruct.id,
        fileName,
        report.checksumSha256,
        report.totalRows,
        report.validRows,
        report.duplicateRows,
        report.errorRows,
        rows.length,
        JSON.stringify({ ...summary, preservedMappingsCount }),
        actorUserId,
        now
      ]
    );
  });
  return {
    validation: summary,
    importedCount: rows.length,
    preservedMappingsCount,
    importHistoryId
  };
}

// server/db/seed.ts
var ROLES_SEED = [
  { code: "SUPER_ADMIN", name: "Super Administrator", description: "Global system governance, security, roles, settings, and full administrative authority.", isReadOnly: 0 },
  { code: "REGIONAL_ADMIN", name: "Regional/National Administrator", description: "Regional/national campaign configuration, targets, approvals, and regional user management.", isReadOnly: 0 },
  { code: "REGIONAL_COORDINATOR", name: "Regional Coordinator", description: "Regional oversight, report review, approval, and correction authorization.", isReadOnly: 0 },
  { code: "ZONE_COORDINATOR", name: "Zone Coordinator", description: "Zone-level review, approval, target coordination, and correction review.", isReadOnly: 0 },
  { code: "WOREDA_ADMIN", name: "Woreda Administrator", description: "Woreda reporting oversight, team management, and approval (excluding own submissions).", isReadOnly: 0 },
  { code: "DATA_ENTRY_OFFICER", name: "Data Entry Officer", description: "Creates, edits drafts, and submits daily campaign reports within assigned Woreda/Settlement.", isReadOnly: 0 },
  { code: "VACCINE_LOGISTICS_OFFICER", name: "Vaccine and Logistics Officer", description: "Manages nOPV2/bOPV cold-chain ledger, receipts, distribution, returns, and wastage.", isReadOnly: 0 },
  { code: "SURVEILLANCE_OFFICER", name: "Surveillance Officer", description: "Manages AFP and AEFI alerts, case follow-ups, and restricted case investigation notes.", isReadOnly: 0 },
  { code: "SECURITY_MONITORING_OFFICER", name: "Security Monitoring Officer", description: "Monitors security-affected settlements, accessibility status, and unreached population.", isReadOnly: 0 },
  { code: "SOCIAL_MOBILIZATION_OFFICER", name: "Social Mobilization Officer", description: "Manages household visits, community meetings, IPC, and zero-dose/under-vaccinated tracking.", isReadOnly: 0 },
  { code: "COMMAND_ROOM_VIEWER", name: "Command Room Viewer", description: "Strictly read-only executive command room and analytics access within assigned scope.", isReadOnly: 1 },
  { code: "AUDITOR", name: "Auditor", description: "Read-only access to all reports, correction histories, and immutable system audit logs.", isReadOnly: 1 }
];
var PERMISSIONS_SEED = [
  ["daily_report:create", "daily_report", "create"],
  ["daily_report:read", "daily_report", "read"],
  ["daily_report:update", "daily_report", "update"],
  ["daily_report:delete", "daily_report", "delete"],
  ["daily_report:submit", "daily_report", "submit"],
  ["daily_report:review", "daily_report", "review"],
  ["daily_report:approve", "daily_report", "approve"],
  ["daily_report:correction_request", "daily_report", "correction_request"],
  ["daily_report:correction_approve", "daily_report", "correction_approve"],
  ["vaccine:read", "vaccine", "read"],
  ["vaccine:manage", "vaccine", "manage"],
  ["surveillance:read", "surveillance", "read"],
  ["surveillance:manage", "surveillance", "manage"],
  ["surveillance:sensitive_read", "surveillance", "sensitive_read"],
  ["security_area:read", "security_area", "read"],
  ["security_area:manage", "security_area", "manage"],
  ["zero_dose:read", "zero_dose", "read"],
  ["zero_dose:manage", "zero_dose", "manage"],
  ["teams:read", "teams", "read"],
  ["teams:manage", "teams", "manage"],
  ["socmob:read", "socmob", "read"],
  ["socmob:manage", "socmob", "manage"],
  ["campaign:read", "campaign", "read"],
  ["campaign:manage", "campaign", "manage"],
  ["target:manage", "target", "manage"],
  ["import_export:read", "import_export", "read"],
  ["import_export:import", "import_export", "import"],
  ["import_export:rollback", "import_export", "rollback"],
  ["import_export:export", "import_export", "export"],
  ["user:read", "user", "read"],
  ["user:manage", "user", "manage"],
  ["audit:read", "audit", "read"],
  ["settings:manage", "settings", "manage"],
  ["alert:read", "alert", "read"],
  ["alert:manage", "alert", "manage"],
  ["backup:manage", "backup", "manage"],
  ["branding:manage", "branding", "manage"],
  ["settings:visibility", "settings", "visibility"],
  ["data:reset", "data", "reset"]
];
var ROLE_PERMISSION_MAP = {
  SUPER_ADMIN: PERMISSIONS_SEED.map(([code]) => code),
  REGIONAL_ADMIN: [
    "daily_report:read",
    "daily_report:update",
    "daily_report:review",
    "daily_report:approve",
    "daily_report:correction_request",
    "daily_report:correction_approve",
    "vaccine:read",
    "vaccine:manage",
    "surveillance:read",
    "surveillance:sensitive_read",
    "security_area:read",
    "security_area:manage",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "campaign:manage",
    "target:manage",
    "import_export:read",
    "import_export:import",
    "import_export:rollback",
    "import_export:export",
    "user:read",
    "user:manage",
    "audit:read",
    "settings:manage",
    "alert:read",
    "alert:manage"
  ],
  REGIONAL_COORDINATOR: [
    "daily_report:read",
    "daily_report:review",
    "daily_report:approve",
    "daily_report:correction_request",
    "daily_report:correction_approve",
    "vaccine:read",
    "surveillance:read",
    "surveillance:manage",
    "surveillance:sensitive_read",
    "security_area:read",
    "security_area:manage",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "target:manage",
    "import_export:read",
    "import_export:export",
    "user:read",
    "user:manage",
    "alert:read",
    "alert:manage"
  ],
  ZONE_COORDINATOR: [
    "daily_report:read",
    "daily_report:review",
    "daily_report:approve",
    "daily_report:correction_request",
    "daily_report:correction_approve",
    "vaccine:read",
    "vaccine:manage",
    "surveillance:read",
    "surveillance:manage",
    "surveillance:sensitive_read",
    "security_area:read",
    "security_area:manage",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "target:manage",
    "import_export:read",
    "import_export:export",
    "user:read",
    "alert:read",
    "alert:manage"
  ],
  WOREDA_ADMIN: [
    "daily_report:create",
    "daily_report:read",
    "daily_report:update",
    "daily_report:delete",
    "daily_report:submit",
    "daily_report:review",
    "daily_report:approve",
    "daily_report:correction_request",
    "vaccine:read",
    "vaccine:manage",
    "surveillance:read",
    "surveillance:manage",
    "security_area:read",
    "security_area:manage",
    "zero_dose:read",
    "zero_dose:manage",
    "teams:read",
    "teams:manage",
    "socmob:read",
    "socmob:manage",
    "campaign:read",
    "import_export:read",
    "import_export:import",
    "import_export:export",
    "user:read",
    "user:manage",
    "alert:read",
    "alert:manage"
  ],
  DATA_ENTRY_OFFICER: [
    "daily_report:create",
    "daily_report:read",
    "daily_report:update",
    "daily_report:delete",
    "daily_report:submit",
    "daily_report:correction_request",
    "vaccine:read",
    "vaccine:manage",
    "surveillance:read",
    "surveillance:manage",
    "security_area:read",
    "zero_dose:read",
    "zero_dose:manage",
    "teams:read",
    "teams:manage",
    "socmob:read",
    "socmob:manage",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read"
  ],
  VACCINE_LOGISTICS_OFFICER: [
    "daily_report:read",
    "vaccine:read",
    "vaccine:manage",
    "surveillance:read",
    "security_area:read",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read",
    "alert:manage"
  ],
  SURVEILLANCE_OFFICER: [
    "daily_report:read",
    "vaccine:read",
    "surveillance:read",
    "surveillance:manage",
    "surveillance:sensitive_read",
    "security_area:read",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read",
    "alert:manage"
  ],
  SECURITY_MONITORING_OFFICER: [
    "daily_report:read",
    "vaccine:read",
    "surveillance:read",
    "security_area:read",
    "security_area:manage",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read",
    "alert:manage"
  ],
  SOCIAL_MOBILIZATION_OFFICER: [
    "daily_report:read",
    "vaccine:read",
    "surveillance:read",
    "security_area:read",
    "zero_dose:read",
    "zero_dose:manage",
    "teams:read",
    "socmob:read",
    "socmob:manage",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read"
  ],
  COMMAND_ROOM_VIEWER: [
    "daily_report:read",
    "vaccine:read",
    "surveillance:read",
    "security_area:read",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "alert:read"
  ],
  AUDITOR: [
    "daily_report:read",
    "vaccine:read",
    "surveillance:read",
    "surveillance:sensitive_read",
    "security_area:read",
    "zero_dose:read",
    "teams:read",
    "socmob:read",
    "campaign:read",
    "import_export:read",
    "import_export:export",
    "user:read",
    "audit:read",
    "alert:read"
  ]
};
function slugCode(prefix, name, index) {
  const clean = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 18);
  return `${prefix}_${clean || "ITEM"}_${index}`;
}
async function seedDatabase(db) {
  for (const role of ROLES_SEED) {
    const existing = await db.queryOne("SELECT id FROM roles WHERE code = $1", [role.code]);
    if (!existing) {
      await db.execute(
        "INSERT INTO roles (code, name, description, is_read_only, is_system_role) VALUES ($1, $2, $3, $4, 1)",
        [role.code, role.name, role.description, role.isReadOnly]
      );
    }
  }
  for (const [code, resource, action] of PERMISSIONS_SEED) {
    const existing = await db.queryOne("SELECT id FROM permissions WHERE code = $1", [code]);
    if (!existing) {
      await db.execute(
        "INSERT INTO permissions (code, resource, action, description) VALUES ($1, $2, $3, $4)",
        [code, resource, action, `${resource}:${action}`]
      );
    }
  }
  const allRoles = await db.query("SELECT id, code FROM roles");
  const allPerms = await db.query("SELECT id, code FROM permissions");
  const permByCode = new Map(allPerms.map((p) => [p.code, p.id]));
  for (const role of allRoles) {
    const perms = ROLE_PERMISSION_MAP[role.code] ?? [];
    for (const pCode of perms) {
      const pId = permByCode.get(pCode);
      if (!pId) continue;
      const exists = await db.queryOne(
        "SELECT role_id FROM role_permissions WHERE role_id = $1 AND permission_id = $2",
        [role.id, pId]
      );
      if (!exists) {
        await db.execute("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)", [role.id, pId]);
      }
    }
  }
  await db.execute(
    `DELETE FROM role_permissions
     WHERE role_id IN (SELECT id FROM roles WHERE code <> 'SUPER_ADMIN')
       AND permission_id IN (SELECT id FROM permissions WHERE code IN ('backup:manage','branding:manage','settings:visibility','data:reset'))`
  );
  const defaultSettings = [
    ["wastage_alert_threshold_pct", 15, "Flag vaccine inventory entries exceeding this wastage rate (%)"],
    ["high_coverage_alert_pct", 110, "Soft validation warning when daily or cumulative coverage exceeds this percentage"],
    ["supported_languages", ["en", "om", "am"], "Enabled UI localization languages (English, Afaan Oromo, Amharic)"],
    ["default_language", "en", "Default application interface language"]
  ];
  for (const [key, val, desc] of defaultSettings) {
    const exists = await db.queryOne("SELECT key FROM system_settings WHERE key = $1", [key]);
    if (!exists) {
      await db.execute(
        "INSERT INTO system_settings (key, value_json, description) VALUES ($1, $2, $3)",
        [key, JSON.stringify(val), desc]
      );
    }
  }
  const bootstrapPassword = process.env.OHB_BOOTSTRAP_ADMIN_PASSWORD?.trim();
  if (bootstrapPassword) {
    const adminRole = await db.queryOne("SELECT id FROM roles WHERE code = $1", ["SUPER_ADMIN"]);
    const existingAdmin = await db.queryOne(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN'`
    );
    if (adminRole && !existingAdmin) {
      const adminId = await db.insertReturningId(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        ["ohb_admin", "admin@ohb.gov.et", "OHB Super Administrator", hashPassword(bootstrapPassword), adminRole.id]
      );
      await db.execute(
        `INSERT INTO user_geographical_assignments (user_id, scope_level, is_primary) VALUES ($1, 'NATIONAL', 1)`,
        [adminId]
      );
    }
  }
  await seedEmailSettingsAndTemplates(db);
  await seedBrandingAndVisibilityDefaults(db);
  const regionCount = await db.queryOne("SELECT COUNT(*) AS cnt FROM regions");
  if (Number(regionCount?.cnt ?? 0) > 0) {
    await syncExistingCampaignYearsAndRounds(db);
    await ensureAdministrativeStructuresSeeded(db);
    return;
  }
  const csvPath = path5.resolve(
    process.cwd(),
    "public",
    "assets",
    "aistudio",
    "Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv"
  );
  if (!fs5.existsSync(csvPath)) {
    throw new Error(`Missing baseline CSV dataset at ${csvPath}`);
  }
  const rawCsv = fs5.readFileSync(csvPath, "utf-8");
  const fileChecksum = sha256Hex(rawCsv);
  const records = parseCsvRecords(rawCsv);
  await db.transaction(async (tx) => {
    const regionId = await tx.insertReturningId(
      `INSERT INTO regions (code, name, is_active) VALUES ('OR', 'Oromia', 1)`
    );
    const campaignId = await tx.insertReturningId(
      `INSERT INTO campaigns (
        code, name, campaign_year, round_number, vaccines_used_json,
        nopv2_doses_per_vial, bopv_doses_per_vial, total_days, target_divisor_days,
        include_60_120m_in_total, include_lost_in_wastage, wastage_alert_threshold_pct,
        start_date, end_date, status
      ) VALUES ($1, $2, 2026, 1, '["nOPV2","bOPV"]', 50, 20, 6, 4, 0, 0, 15.0, '2026-03-01', '2026-03-06', 'ACTIVE')`,
      ["2026-R1-NOPV2-BOPV", "2026_Round 1 nOPV2 and bOPV Co-administration"]
    );
    const dayDates = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
    for (let d = 1; d <= 6; d++) {
      await tx.execute(
        `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
         VALUES ($1, $2, $3, $4, $5)`,
        [campaignId, d, `Day ${d}`, dayDates[d - 1], d <= 4 ? "REGULAR" : "MOP_UP"]
      );
    }
    const zoneCache = /* @__PURE__ */ new Map();
    const woredaCache = /* @__PURE__ */ new Map();
    const duplicateWoredaRows = [];
    let zoneCounter = 1;
    let woredaCounter = 1;
    const day1Rows = records.filter(
      (r) => r.worksheet_name === "Day1" && Number(r.source_row_number) >= 5 && Number(r.source_row_number) <= 265
    );
    for (const row of day1Rows) {
      const rawZone = row.column_C.trim();
      const rawWoreda = row.column_D.trim();
      const zoneName = resolveCanonicalZoneName(rawZone);
      const woredaName = resolveCanonicalWoredaName(rawWoreda);
      let zoneId = zoneCache.get(zoneName.toLowerCase());
      if (!zoneId) {
        const zType = /city/i.test(zoneName) ? "CITY_ADMIN" : /town/i.test(zoneName) ? "TOWN_ADMIN" : "ZONE";
        zoneId = await tx.insertReturningId(
          `INSERT INTO zones (region_id, code, name, zone_type, aliases_json)
           VALUES ($1, $2, $3, $4, $5)`,
          [regionId, slugCode("ZN", zoneName, zoneCounter++), zoneName, zType, JSON.stringify([rawZone])]
        );
        zoneCache.set(zoneName.toLowerCase(), zoneId);
      }
      const wKey = `${zoneId}::${woredaName.toLowerCase()}`;
      if (woredaCache.has(wKey)) {
        duplicateWoredaRows.push({ row: row.source_row_number, zone: zoneName, woreda: rawWoreda });
        continue;
      }
      const woredaId = await tx.insertReturningId(
        `INSERT INTO woredas (zone_id, code, name, aliases_json, display_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          zoneId,
          slugCode("WR", woredaName, woredaCounter++),
          woredaName,
          JSON.stringify(rawWoreda !== woredaName ? [rawWoreda] : []),
          Number(row.column_A.trim() || woredaCounter)
        ]
      );
      woredaCache.set(wKey, woredaId);
      const targetVal = Number(row.column_F.trim() || 0);
      await tx.execute(
        `INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target)
         VALUES ($1, $2, $3)`,
        [campaignId, woredaId, Number.isFinite(targetVal) ? targetVal : 0]
      );
    }
    const saaRows = records.filter(
      (r) => r.worksheet_name === "Security Affected Areas" && Number(r.source_row_number) >= 7 && Number(r.source_row_number) <= 627 && r.column_A.trim() !== ""
    );
    let settlementCounter = 1;
    let shiftedArsiCount = 0;
    const settlementCache = /* @__PURE__ */ new Map();
    for (const row of saaRows) {
      const sourceSn = Number(row.column_A.trim());
      const colB = row.column_B.trim();
      const isShifted = colB !== "Oromia";
      let rawZone;
      let rawWoreda;
      let settlementName;
      let subZoneNote = null;
      if (isShifted) {
        shiftedArsiCount++;
        rawZone = row.column_B.trim();
        rawWoreda = row.column_C.trim();
        settlementName = row.column_D.trim();
        const extraNote = row.column_E.trim();
        subZoneNote = extraNote && extraNote.toLowerCase() !== settlementName.toLowerCase() ? extraNote : null;
      } else {
        rawZone = row.column_C.trim();
        rawWoreda = row.column_D.trim();
        settlementName = row.column_E.trim();
      }
      const zoneName = resolveCanonicalZoneName(rawZone);
      const woredaName = resolveCanonicalWoredaName(rawWoreda);
      let zoneId = zoneCache.get(zoneName.toLowerCase());
      if (!zoneId) {
        zoneId = await tx.insertReturningId(
          `INSERT INTO zones (region_id, code, name, zone_type, aliases_json)
           VALUES ($1, $2, $3, 'ZONE', $4)`,
          [regionId, slugCode("ZN", zoneName, zoneCounter++), zoneName, JSON.stringify([rawZone])]
        );
        zoneCache.set(zoneName.toLowerCase(), zoneId);
      }
      const wKey = `${zoneId}::${woredaName.toLowerCase()}`;
      let woredaId = woredaCache.get(wKey);
      if (!woredaId) {
        woredaId = await tx.insertReturningId(
          `INSERT INTO woredas (zone_id, code, name, aliases_json, display_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [zoneId, slugCode("WR", woredaName, woredaCounter++), woredaName, JSON.stringify([rawWoreda]), woredaCounter]
        );
        woredaCache.set(wKey, woredaId);
      }
      const sKey = `${woredaId}::${settlementName.toLowerCase()}`;
      let settlementId = settlementCache.get(sKey);
      if (!settlementId) {
        settlementId = await tx.insertReturningId(
          `INSERT INTO settlements (woreda_id, code, name, is_security_affected, coords_verified)
           VALUES ($1, $2, $3, 1, 0)`,
          [woredaId, slugCode("ST", settlementName, settlementCounter++), settlementName]
        );
        settlementCache.set(sKey, settlementId);
      }
      const opRemark = isShifted ? `Imported from baseline Security Affected Areas (S.N ${sourceSn}); auto-repaired left-shifted Arsi columns.` : `Imported from baseline Security Affected Areas (S.N ${sourceSn}).`;
      await tx.execute(
        `INSERT INTO security_affected_areas (
          campaign_id, woreda_id, settlement_id, source_sn,
          security_classification, accessibility_status, unreached_population,
          sub_zone_note, operational_remarks
        ) VALUES ($1, $2, $3, $4, 'CONFLICT_AFFECTED', 'UNDER_ASSESSMENT', 0, $5, $6)`,
        [campaignId, woredaId, settlementId, sourceSn, subZoneNote, opRemark]
      );
    }
    await tx.execute(
      `INSERT INTO import_batches (
        campaign_id, file_name, file_checksum_sha256, import_type, status,
        total_rows, valid_rows, error_rows, duplicate_rows, validation_summary_json, completed_at
      ) VALUES ($1, $2, $3, 'BASELINE_MASTER_SEED', 'IMPORTED', $4, $5, $6, $7, $8, $9)`,
      [
        campaignId,
        "Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv",
        fileChecksum,
        records.length,
        woredaCache.size + settlementCache.size,
        shiftedArsiCount,
        duplicateWoredaRows.length,
        JSON.stringify({
          canonicalZonesLoaded: zoneCache.size,
          canonicalWoredasLoaded: woredaCache.size,
          securitySettlementsLoaded: settlementCache.size,
          duplicateWoredaRowsSkipped: duplicateWoredaRows,
          shiftedArsiRowsRepaired: shiftedArsiCount,
          notes: [
            'Day1-Day6 col_E hardcoded "2nd Day" ignored; replaced with Campaign Days 1..6.',
            "Summary #REF! formulas and hardcoded AC23=3 excluded per OHB data integrity rules.",
            "Target Planned values preserved as 0 from workbook without synthetic fabrication."
          ]
        }),
        (/* @__PURE__ */ new Date()).toISOString()
      ]
    );
  });
  await syncExistingCampaignYearsAndRounds(db);
  await ensureAdministrativeStructuresSeeded(db);
}

// server/routes/auth.ts
import crypto4 from "node:crypto";
import express from "express";

// server/middleware/auth.ts
function createAuthMiddleware(db) {
  return async function requireAuth(req, res, next) {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        res.status(401).json({ detail: "Authentication credentials missing." });
        return;
      }
      const token = authHeader.slice(7).trim();
      let payload;
      try {
        payload = verifyJwtToken(token);
      } catch {
        res.status(401).json({ detail: "Invalid or expired access token." });
        return;
      }
      if (payload.type !== "access") {
        res.status(401).json({ detail: "Invalid token type." });
        return;
      }
      const session = await db.queryOne(
        `SELECT id, revoked_at, expires_at FROM user_sessions WHERE jti = $1 AND user_id = $2`,
        [payload.jti, Number(payload.sub)]
      );
      if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
        res.status(401).json({ detail: "Session has been revoked or expired." });
        return;
      }
      const userRow = await db.queryOne(
        `SELECT u.id, u.username, u.email, u.full_name, u.role_id,
                r.code AS role_code, r.name AS role_name, r.is_read_only, u.is_active
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = $1`,
        [Number(payload.sub)]
      );
      if (!userRow || !userRow.is_active) {
        res.status(403).json({ detail: "User account is inactive or unavailable." });
        return;
      }
      const permRows = await db.query(
        `SELECT p.code
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = $1`,
        [userRow.role_id]
      );
      const assignments = await db.query(
        `SELECT id, scope_level, region_id, zone_id, woreda_id, settlement_id, is_primary
         FROM user_geographical_assignments
         WHERE user_id = $1`,
        [userRow.id]
      );
      const visibleSettings = await getVisibleSettingsForRole(db, userRow.role_code);
      req.authUser = {
        id: userRow.id,
        username: userRow.username,
        email: userRow.email,
        fullName: userRow.full_name,
        roleId: userRow.role_id,
        roleCode: userRow.role_code,
        roleName: userRow.role_name,
        isReadOnly: Boolean(userRow.is_read_only),
        permissions: permRows.map((p) => p.code),
        visibleSettings,
        assignments,
        jti: payload.jti
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
function requirePermission(permissionCode) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ detail: "Authentication required." });
      return;
    }
    if (user.isReadOnly && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      res.status(403).json({ detail: "Read-only role cannot perform write operations." });
      return;
    }
    if (!user.permissions.includes(permissionCode)) {
      res.status(403).json({ detail: `Missing required permission: ${permissionCode}` });
      return;
    }
    next();
  };
}
function requireSuperAdmin(req, res, next) {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ detail: "Authentication required." });
    return;
  }
  if (user.roleCode !== "SUPER_ADMIN") {
    res.status(403).json({ detail: "Super Administrator privileges are required for this action." });
    return;
  }
  next();
}
function requireSettingVisible(sectionKey) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ detail: "Authentication required." });
      return;
    }
    if (user.roleCode === "SUPER_ADMIN") {
      next();
      return;
    }
    if (!user.visibleSettings.includes(sectionKey)) {
      res.status(403).json({ detail: `Access to section "${sectionKey}" is restricted for your role.` });
      return;
    }
    next();
  };
}
function isNationalOrSuper(user) {
  if (user.roleCode === "SUPER_ADMIN") return true;
  return user.assignments.some((a) => a.scope_level === "NATIONAL");
}
async function canAccessWoreda(db, user, woredaId) {
  if (isNationalOrSuper(user)) return true;
  if (user.assignments.length === 0) return false;
  const geo = await db.queryOne(
    `SELECT w.id AS woreda_id, z.id AS zone_id, z.region_id AS region_id
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     WHERE w.id = $1`,
    [woredaId]
  );
  if (!geo) return false;
  for (const a of user.assignments) {
    if (a.scope_level === "REGION" && a.region_id === geo.region_id) return true;
    if (a.scope_level === "ZONE" && a.zone_id === geo.zone_id) return true;
    if (a.scope_level === "WOREDA" && a.woreda_id === geo.woreda_id) return true;
  }
  return false;
}
async function canAccessSettlement(db, user, settlementId) {
  if (isNationalOrSuper(user)) return true;
  const row = await db.queryOne(
    `SELECT s.id AS settlement_id, w.id AS woreda_id, z.id AS zone_id, z.region_id AS region_id
     FROM settlements s
     JOIN woredas w ON w.id = s.woreda_id
     JOIN zones z ON z.id = w.zone_id
     WHERE s.id = $1`,
    [settlementId]
  );
  if (!row) return false;
  for (const a of user.assignments) {
    if (a.scope_level === "REGION" && a.region_id === row.region_id) return true;
    if (a.scope_level === "ZONE" && a.zone_id === row.zone_id) return true;
    if (a.scope_level === "WOREDA" && a.woreda_id === row.woreda_id) return true;
    if (a.scope_level === "SETTLEMENT" && a.settlement_id === row.settlement_id) return true;
  }
  return false;
}
function buildWoredaScopeFilter(user, startParamIndex, woredaIdExpr = "w.id", zoneIdExpr = "z.id", regionIdExpr = "z.region_id") {
  if (isNationalOrSuper(user)) {
    return { sql: "1=1", params: [], nextIndex: startParamIndex };
  }
  if (user.assignments.length === 0) {
    return { sql: "1=0", params: [], nextIndex: startParamIndex };
  }
  const parts = [];
  const params = [];
  let idx = startParamIndex;
  for (const a of user.assignments) {
    if (a.scope_level === "REGION" && a.region_id != null) {
      parts.push(`${regionIdExpr} = $${idx++}`);
      params.push(a.region_id);
    } else if (a.scope_level === "ZONE" && a.zone_id != null) {
      parts.push(`${zoneIdExpr} = $${idx++}`);
      params.push(a.zone_id);
    } else if (a.scope_level === "WOREDA" && a.woreda_id != null) {
      parts.push(`${woredaIdExpr} = $${idx++}`);
      params.push(a.woreda_id);
    } else if (a.scope_level === "SETTLEMENT" && a.woreda_id != null) {
      parts.push(`${woredaIdExpr} = $${idx++}`);
      params.push(a.woreda_id);
    }
  }
  if (parts.length === 0) {
    return { sql: "1=0", params: [], nextIndex: startParamIndex };
  }
  return { sql: `(${parts.join(" OR ")})`, params, nextIndex: idx };
}
async function recordAuditLog(db, entry) {
  if (process.env.ENABLE_AUDIT_LOG?.toLowerCase() === "false") return;
  const ip = entry.req?.ip || entry.req?.socket?.remoteAddress || null;
  const ua = entry.req?.headers["user-agent"] || null;
  await db.execute(
    `INSERT INTO audit_logs (
      actor_user_id, actor_username, action, entity_type, entity_id,
      before_state_json, after_state_json, ip_address, user_agent
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      entry.actorUserId ?? null,
      entry.actorUsername ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.beforeState !== void 0 ? JSON.stringify(entry.beforeState) : null,
      entry.afterState !== void 0 ? JSON.stringify(entry.afterState) : null,
      ip,
      ua
    ]
  );
}
async function createNotification(db, payload) {
  await db.execute(
    `INSERT INTO notifications (
      recipient_user_id, title, message, category, related_entity_type, related_entity_id
    ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      payload.recipientUserId,
      payload.title,
      payload.message,
      payload.category,
      payload.relatedEntityType ?? null,
      payload.relatedEntityId ?? null
    ]
  );
}
async function notifyScopedReviewers(db, woredaId, roleCodes, title, message, category, relatedEntityType, relatedEntityId, excludeUserId) {
  const geo = await db.queryOne(
    `SELECT z.id AS zone_id, z.region_id AS region_id
     FROM woredas w JOIN zones z ON z.id = w.zone_id WHERE w.id = $1`,
    [woredaId]
  );
  if (!geo) return;
  const recipients = await db.query(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN user_geographical_assignments uga ON uga.user_id = u.id
     WHERE u.is_active = 1
       AND r.code IN (${roleCodes.map((_, i) => `$${i + 1}`).join(",")})
       AND (
         r.code = 'SUPER_ADMIN'
         OR uga.scope_level = 'NATIONAL'
         OR (uga.scope_level = 'REGION' AND uga.region_id = $${roleCodes.length + 1})
         OR (uga.scope_level = 'ZONE' AND uga.zone_id = $${roleCodes.length + 2})
         OR (uga.scope_level = 'WOREDA' AND uga.woreda_id = $${roleCodes.length + 3})
       )`,
    [...roleCodes, geo.region_id, geo.zone_id, woredaId]
  );
  for (const r of recipients) {
    if (excludeUserId && r.id === excludeUserId) continue;
    await createNotification(db, {
      recipientUserId: r.id,
      title,
      message,
      category,
      relatedEntityType,
      relatedEntityId
    });
  }
}

// server/routes/auth.ts
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      result[k] = decodeURIComponent(v);
    }
  }
  return result;
}
function isHttpsRequest(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const origin = String(req.headers.origin || "").toLowerCase();
  return Boolean(
    req.secure || forwardedProto.split(",")[0].trim() === "https" || origin.startsWith("https://")
  );
}
function setRefreshCookie(req, res, token) {
  const maxAge = 7 * 24 * 60 * 60;
  const attrs = isHttpsRequest(req) ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.setHeader(
    "Set-Cookie",
    `ohb_refresh=${encodeURIComponent(token)}; Path=/api; Max-Age=${maxAge}; ${attrs}`
  );
}
function clearRefreshCookie(req, res) {
  const attrs = isHttpsRequest(req) ? "HttpOnly; Secure; SameSite=None; Partitioned" : "HttpOnly; SameSite=Lax";
  res.setHeader(
    "Set-Cookie",
    `ohb_refresh=; Path=/api; Max-Age=0; ${attrs}`
  );
}
function verifyTrustedOrigin(req) {
  const customHeader = req.headers["x-requested-with"];
  if (customHeader === "OHB-PCMS") return true;
  const origin = req.headers.origin;
  const host = (req.headers["x-forwarded-host"] || req.headers.host || "").toString().split(",")[0].trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
function createAuthRouter(db) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  async function buildSessionResponse(userId, req, res) {
    const user = await db.queryOne(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id,
              u.must_change_password, r.code AS role_code, r.name AS role_name, r.is_read_only
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1`,
      [userId]
    );
    if (!user) {
      throw new Error("User not found during session creation");
    }
    const perms = await db.query(
      `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1`,
      [user.role_id]
    );
    const assignments = await db.query(
      `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
              rg.name AS region_name, zn.name AS zone_name, wr.name AS woreda_name, st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       WHERE uga.user_id = $1`,
      [user.id]
    );
    const jti = crypto4.randomUUID();
    const accessToken = signAccessToken(user.id, user.username, user.role_code, jti);
    const refreshToken = signRefreshToken(user.id, jti);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString();
    await db.execute(
      `INSERT INTO user_sessions (user_id, jti, refresh_token_hash, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        user.id,
        jti,
        sha256Hex(refreshToken),
        req.ip || req.socket?.remoteAddress || null,
        req.headers["user-agent"] || null,
        expiresAt
      ]
    );
    await db.execute(`UPDATE users SET last_login_at = $1 WHERE id = $2`, [(/* @__PURE__ */ new Date()).toISOString(), user.id]);
    setRefreshCookie(req, res, refreshToken);
    const visibleSettings = await getVisibleSettingsForRole(db, user.role_code);
    return {
      accessToken,
      tokenType: "Bearer",
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.full_name,
        phoneNumber: user.phone_number,
        roleCode: user.role_code,
        roleName: user.role_name,
        isReadOnly: Boolean(user.is_read_only),
        mustChangePassword: Boolean(user.must_change_password),
        permissions: perms.map((p) => p.code),
        visibleSettings,
        assignments
      }
    };
  }
  router.get("/bootstrap-status", async (_req, res) => {
    const existingAdmin = await db.queryOne(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN'`
    );
    res.json({ needsInitialAdminSetup: !existingAdmin });
  });
  router.post("/bootstrap-admin", async (req, res) => {
    const existingAdmin = await db.queryOne(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN'`
    );
    if (existingAdmin) {
      res.status(403).json({ detail: "Initial Super Administrator has already been configured." });
      return;
    }
    const { username, email, fullName, password } = req.body ?? {};
    if (!username || !email || !fullName || !password || String(password).length < 10) {
      res.status(400).json({ detail: "Username, email, full name, and a password of at least 10 characters are required." });
      return;
    }
    const superRole = await db.queryOne(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN'`);
    if (!superRole) {
      res.status(500).json({ detail: "SUPER_ADMIN role not initialized." });
      return;
    }
    const userId = await db.transaction(async (tx) => {
      const id = await tx.insertReturningId(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [String(username).trim(), String(email).trim().toLowerCase(), String(fullName).trim(), hashPassword(String(password)), superRole.id]
      );
      await tx.execute(
        `INSERT INTO user_geographical_assignments (user_id, scope_level, is_primary) VALUES ($1, 'NATIONAL', 1)`,
        [id]
      );
      return id;
    });
    const sessionPayload = await buildSessionResponse(userId, req, res);
    await recordAuditLog(db, {
      actorUserId: userId,
      actorUsername: String(username).trim(),
      action: "BOOTSTRAP_SUPER_ADMIN",
      entityType: "users",
      entityId: userId,
      afterState: { username: String(username).trim(), role: "SUPER_ADMIN" },
      req
    });
    res.status(201).json(sessionPayload);
  });
  router.post("/login", async (req, res) => {
    const { identifier, password } = req.body ?? {};
    if (!identifier || !password) {
      res.status(400).json({ detail: "Username/email and password are required." });
      return;
    }
    const cleanId = String(identifier).trim();
    const user = await db.queryOne(
      `SELECT id, username, password_hash, is_active FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)`,
      [cleanId]
    );
    if (!user || !verifyPassword(String(password), user.password_hash)) {
      await recordAuditLog(db, {
        actorUsername: cleanId,
        action: "LOGIN_FAILED",
        entityType: "auth",
        afterState: { reason: "invalid_credentials" },
        req
      });
      res.status(401).json({ detail: "Invalid username/email or password." });
      return;
    }
    if (!user.is_active) {
      res.status(403).json({ detail: "Your account has been deactivated. Contact an administrator." });
      return;
    }
    const sessionPayload = await buildSessionResponse(user.id, req, res);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "LOGIN_SUCCESS",
      entityType: "user_sessions",
      entityId: user.id,
      req
    });
    res.json(sessionPayload);
  });
  router.post("/refresh", async (req, res) => {
    if (!verifyTrustedOrigin(req)) {
      res.status(403).json({ detail: "Untrusted request origin." });
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const refreshToken = cookies.ohb_refresh;
    if (!refreshToken) {
      res.status(401).json({ detail: "No active session cookie." });
      return;
    }
    let payload;
    try {
      payload = verifyJwtToken(refreshToken);
    } catch {
      clearRefreshCookie(req, res);
      res.status(401).json({ detail: "Expired or invalid refresh token." });
      return;
    }
    if (payload.type !== "refresh") {
      res.status(401).json({ detail: "Invalid refresh token type." });
      return;
    }
    const session = await db.queryOne(
      `SELECT id, user_id, refresh_token_hash, revoked_at, expires_at
       FROM user_sessions WHERE jti = $1 AND user_id = $2`,
      [payload.jti, Number(payload.sub)]
    );
    if (!session || session.revoked_at || session.refresh_token_hash !== sha256Hex(refreshToken) || new Date(session.expires_at).getTime() <= Date.now()) {
      clearRefreshCookie(req, res);
      res.status(401).json({ detail: "Session is no longer valid." });
      return;
    }
    const user = await db.queryOne(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id, u.is_active,
              u.must_change_password, r.code AS role_code, r.name AS role_name, r.is_read_only
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [session.user_id]
    );
    if (!user || !user.is_active) {
      clearRefreshCookie(req, res);
      res.status(403).json({ detail: "User account is inactive." });
      return;
    }
    const perms = await db.query(
      `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1`,
      [user.role_id]
    );
    const assignments = await db.query(
      `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
              rg.name AS region_name, zn.name AS zone_name, wr.name AS woreda_name, st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       WHERE uga.user_id = $1`,
      [user.id]
    );
    const visibleSettings = await getVisibleSettingsForRole(db, user.role_code);
    const newAccessToken = signAccessToken(user.id, user.username, user.role_code, payload.jti);
    res.json({
      accessToken: newAccessToken,
      tokenType: "Bearer",
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.full_name,
        phoneNumber: user.phone_number,
        roleCode: user.role_code,
        roleName: user.role_name,
        isReadOnly: Boolean(user.is_read_only),
        mustChangePassword: Boolean(user.must_change_password),
        permissions: perms.map((p) => p.code),
        visibleSettings,
        assignments
      }
    });
  });
  router.post("/logout", requireAuth, async (req, res) => {
    const user = req.authUser;
    await db.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE jti = $2`, [(/* @__PURE__ */ new Date()).toISOString(), user.jti]);
    clearRefreshCookie(req, res);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "LOGOUT",
      entityType: "user_sessions",
      entityId: user.id,
      req
    });
    res.json({ ok: true });
  });
  router.get("/me", requireAuth, async (req, res) => {
    res.json({ user: req.authUser });
  });
  router.post("/change-password", requireAuth, async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (!currentPassword || !newPassword || String(newPassword).length < 10) {
      res.status(400).json({ detail: "Current password and a new password (min 10 chars) are required." });
      return;
    }
    const user = req.authUser;
    const row = await db.queryOne(`SELECT password_hash FROM users WHERE id = $1`, [user.id]);
    if (!row || !verifyPassword(String(currentPassword), row.password_hash)) {
      res.status(400).json({ detail: "Current password is incorrect." });
      return;
    }
    await db.execute(
      `UPDATE users SET password_hash = $1, must_change_password = 0, updated_at = $2 WHERE id = $3`,
      [hashPassword(String(newPassword)), (/* @__PURE__ */ new Date()).toISOString(), user.id]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "PASSWORD_CHANGED",
      entityType: "users",
      entityId: user.id,
      req
    });
    res.json({ ok: true });
  });
  router.post("/reset-password-with-token", async (req, res) => {
    const { resetToken, newPassword } = req.body ?? {};
    if (!resetToken || !newPassword || String(newPassword).length < 10) {
      res.status(400).json({ detail: "Valid reset token and new password (min 10 chars) are required." });
      return;
    }
    const tokenHash = sha256Hex(String(resetToken).trim());
    const tokenRow = await db.queryOne(
      `SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = $1`,
      [tokenHash]
    );
    if (!tokenRow || tokenRow.used_at || new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ detail: "Password reset token is invalid or expired." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE users SET password_hash = $1, must_change_password = 0, updated_at = $2 WHERE id = $3`,
        [hashPassword(String(newPassword)), now, tokenRow.user_id]
      );
      await tx.execute(`UPDATE password_reset_tokens SET used_at = $1 WHERE id = $2`, [now, tokenRow.id]);
      await tx.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [now, tokenRow.user_id]);
    });
    await recordAuditLog(db, {
      actorUserId: tokenRow.user_id,
      action: "PASSWORD_RESET_COMPLETED",
      entityType: "users",
      entityId: tokenRow.user_id,
      req
    });
    res.json({ ok: true });
  });
  router.post("/request-password-reset", async (req, res) => {
    const { identifier } = req.body ?? {};
    const cleanId = String(identifier || "").trim();
    if (!cleanId) {
      res.status(400).json({ detail: "Username or official email address is required." });
      return;
    }
    const user = await db.queryOne(
      `SELECT id, username, email, full_name, is_active
       FROM users
       WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)`,
      [cleanId]
    );
    if (user && user.is_active) {
      const rawToken = crypto4.randomBytes(24).toString("base64url");
      const expiresAt = new Date(Date.now() + 60 * 60 * 1e3).toISOString();
      await db.execute(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [user.id, sha256Hex(rawToken), expiresAt]
      );
      await recordAuditLog(db, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: "PASSWORD_RESET_EMAIL_REQUESTED",
        entityType: "users",
        entityId: user.id,
        req
      });
      const baseAppUrl = (process.env.APP_URL || `${req.protocol}://${req.get("host") || "localhost:3000"}`).replace(/\/$/, "");
      void sendEmailNotification(db, {
        eventKey: "PASSWORD_RESET_REQUEST",
        recipients: [{ email: user.email, name: user.full_name }],
        variables: {
          user_name: user.full_name,
          username: user.username,
          reset_link: `${baseAppUrl}/?resetToken=${encodeURIComponent(rawToken)}`
        },
        secretsToRedact: [rawToken],
        triggeredByUserId: user.id
      }).catch(() => void 0);
    }
    res.json({
      ok: true,
      message: "If an active account matches that username or email, password reset instructions have been sent."
    });
  });
  router.get("/sessions", requireAuth, async (req, res) => {
    const user = req.authUser;
    const sessions = await db.query(
      `SELECT id, jti, ip_address, user_agent, created_at, expires_at, revoked_at
       FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [user.id]
    );
    res.json({ sessions, currentJti: user.jti });
  });
  router.post("/sessions/:sessionId/revoke", requireAuth, async (req, res) => {
    const user = req.authUser;
    const sessionId = Number(req.params.sessionId);
    await db.execute(
      `UPDATE user_sessions SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL`,
      [(/* @__PURE__ */ new Date()).toISOString(), sessionId, user.id]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "SESSION_REVOKED",
      entityType: "user_sessions",
      entityId: sessionId,
      req
    });
    res.json({ ok: true });
  });
  router.get("/activate-account/preview", async (req, res) => {
    const rawToken = String(req.query.token || "").trim();
    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ valid: false, status: "INVALID", detail: "Activation token is missing or invalid." });
      return;
    }
    const tokenHash = sha256Hex(rawToken);
    const inv = await db.queryOne(
      `SELECT ui.id, ui.user_id, ui.email, ui.username AS invite_username, ui.role_code,
              ui.status, ui.expires_at, ui.activated_at, ui.revoked_at,
              u.full_name, u.username AS current_username, u.is_active, u.invitation_status,
              r.name AS role_name
       FROM user_invitations ui
       JOIN users u ON u.id = ui.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE ui.token_hash = $1`,
      [tokenHash]
    );
    if (!inv) {
      res.status(404).json({ valid: false, status: "INVALID", detail: "Activation link is invalid or unrecognized." });
      return;
    }
    if (inv.status === "ACTIVATED" || inv.activated_at || inv.is_active && inv.invitation_status === "ACTIVATED") {
      res.status(400).json({
        valid: false,
        status: "ACTIVATED",
        detail: "This account has already been activated. Please proceed to Sign In."
      });
      return;
    }
    if (inv.status === "REVOKED" || inv.revoked_at) {
      res.status(400).json({
        valid: false,
        status: "REVOKED",
        detail: "This invitation link has been revoked by an administrator. Request a new invitation if you still need access."
      });
      return;
    }
    if (inv.status === "EXPIRED" || new Date(inv.expires_at).getTime() <= Date.now()) {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await db.transaction(async (tx) => {
        await tx.execute(`UPDATE user_invitations SET status = 'EXPIRED', updated_at = $1 WHERE id = $2`, [now, inv.id]);
        await tx.execute(
          `UPDATE users SET invitation_status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND invitation_status <> 'ACTIVATED'`,
          [now, inv.user_id]
        );
      });
      res.status(400).json({
        valid: false,
        status: "EXPIRED",
        detail: "This invitation link has expired. Please ask an administrator to resend a new invitation."
      });
      return;
    }
    const assignments = await db.query(
      `SELECT uga.scope_level, rg.name AS region_name, zn.name AS zone_name, wr.name AS woreda_name, st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       WHERE uga.user_id = $1`,
      [inv.user_id]
    );
    res.json({
      valid: true,
      account: {
        fullName: inv.full_name,
        email: inv.email,
        username: inv.current_username,
        roleCode: inv.role_code,
        roleName: inv.role_name,
        expiresAt: inv.expires_at,
        assignments
      }
    });
  });
  router.post("/activate-account", async (req, res) => {
    const { token, username, password, confirmPassword } = req.body ?? {};
    const rawToken = String(token || "").trim();
    const cleanPassword = String(password || "");
    const cleanConfirm = String(confirmPassword || "");
    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ detail: "Activation token is missing or invalid." });
      return;
    }
    if (cleanPassword !== cleanConfirm) {
      res.status(400).json({ detail: "Password and confirm password do not match." });
      return;
    }
    const pwErrors = [];
    if (cleanPassword.length < 10) pwErrors.push("at least 10 characters");
    if (!/[A-Z]/.test(cleanPassword)) pwErrors.push("an uppercase letter");
    if (!/[a-z]/.test(cleanPassword)) pwErrors.push("a lowercase letter");
    if (!/[0-9]/.test(cleanPassword)) pwErrors.push("a number");
    if (!/[^A-Za-z0-9]/.test(cleanPassword)) pwErrors.push("a special character");
    if (pwErrors.length > 0) {
      res.status(400).json({
        detail: `Password does not meet security policy. Required: ${pwErrors.join(", ")}.`
      });
      return;
    }
    const tokenHash = sha256Hex(rawToken);
    const inv = await db.queryOne(
      `SELECT ui.id, ui.user_id, ui.email, ui.username, ui.role_code, ui.status, ui.expires_at,
              ui.activated_at, ui.revoked_at, u.username AS current_username, u.is_active, u.invitation_status
       FROM user_invitations ui
       JOIN users u ON u.id = ui.user_id
       WHERE ui.token_hash = $1`,
      [tokenHash]
    );
    if (!inv) {
      res.status(404).json({ detail: "Invalid activation token." });
      return;
    }
    if (inv.status === "ACTIVATED" || inv.activated_at || inv.is_active && inv.invitation_status === "ACTIVATED") {
      res.status(400).json({ detail: "This account has already been activated. Each activation link can only be used once." });
      return;
    }
    if (inv.status === "REVOKED" || inv.revoked_at) {
      res.status(400).json({ detail: "This invitation link has been revoked by an administrator." });
      return;
    }
    if (inv.status === "EXPIRED" || new Date(inv.expires_at).getTime() <= Date.now()) {
      const nowExp = (/* @__PURE__ */ new Date()).toISOString();
      await db.transaction(async (tx) => {
        await tx.execute(`UPDATE user_invitations SET status = 'EXPIRED', updated_at = $1 WHERE id = $2`, [nowExp, inv.id]);
        await tx.execute(
          `UPDATE users SET invitation_status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND invitation_status <> 'ACTIVATED'`,
          [nowExp, inv.user_id]
        );
      });
      res.status(400).json({ detail: "This invitation link has expired. Ask an administrator to resend your invitation." });
      return;
    }
    const desiredUsername = String(username || inv.current_username || "").trim();
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(desiredUsername)) {
      res.status(400).json({ detail: "Username must be 3-40 characters using letters, numbers, dots, underscores, or hyphens." });
      return;
    }
    const conflictingUser = await db.queryOne(
      `SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2`,
      [desiredUsername, inv.user_id]
    );
    if (conflictingUser) {
      res.status(409).json({ detail: `Username "${desiredUsername}" is already in use. Choose another username.` });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const passwordHash = hashPassword(cleanPassword);
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE users
         SET username = $1, password_hash = $2, is_active = 1, must_change_password = 0,
             invitation_status = 'ACTIVATED', activated_at = $3, updated_at = $3
         WHERE id = $4`,
        [desiredUsername, passwordHash, now, inv.user_id]
      );
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'ACTIVATED', username = $1, activated_at = $2, updated_at = $2
         WHERE id = $3`,
        [desiredUsername, now, inv.id]
      );
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND id <> $3 AND status IN ('PENDING','SENT','FAILED')`,
        [now, inv.user_id, inv.id]
      );
    });
    await recordAuditLog(db, {
      actorUserId: inv.user_id,
      actorUsername: desiredUsername,
      action: "USER_ACCOUNT_ACTIVATED",
      entityType: "users",
      entityId: inv.user_id,
      afterState: {
        invitationId: inv.id,
        username: desiredUsername,
        email: inv.email,
        roleCode: inv.role_code,
        activatedAt: now
      },
      req
    });
    res.json({
      ok: true,
      username: desiredUsername,
      email: inv.email,
      message: "Your OHB-PCMS account has been activated. You can now sign in with your password."
    });
  });
  return router;
}

// server/routes/campaigns.ts
import express2 from "express";
function createCampaignsRouter(db) {
  const router = express2.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.get("/", requirePermission("campaign:read"), async (_req, res) => {
    const campaigns = await db.query(
      `SELECT c.*,
              cy.id AS joined_year_id,
              cy.name AS year_name,
              cy.status AS year_status,
              cy.is_active AS year_is_active,
              cy.is_default AS year_is_default,
              cr.id AS campaign_round_id,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.is_active, CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END) AS round_is_active,
              COALESCE(cr.status, c.status) AS round_status
       FROM campaigns c
       LEFT JOIN campaign_years cy ON cy.id = c.campaign_year_id OR cy.year = c.campaign_year
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       ORDER BY c.campaign_year DESC, c.round_number ASC, c.id ASC`
    );
    const yearsRows = await db.query(
      `SELECT * FROM campaign_years ORDER BY year DESC, id DESC`
    );
    const days = await db.query(
      `SELECT * FROM campaign_days ORDER BY campaign_id, day_number`
    );
    const daysMap = /* @__PURE__ */ new Map();
    for (const d of days) {
      const cid = Number(d.campaign_id);
      const list = daysMap.get(cid) ?? [];
      list.push(d);
      daysMap.set(cid, list);
    }
    const enrichedCampaigns = campaigns.map((c) => ({
      ...c,
      id: Number(c.id),
      campaign_year: Number(c.campaign_year),
      campaign_year_id: Number(c.campaign_year_id || c.joined_year_id || 0) || null,
      round_number: Number(c.round_number),
      round_label: String(c.effective_round_label || `Round ${c.round_number}`),
      round_is_active: Boolean(c.round_is_active),
      year_is_active: Boolean(c.year_is_active ?? 1),
      year_is_default: Boolean(c.year_is_default),
      nopv2_doses_per_vial: Number(c.nopv2_doses_per_vial || 50),
      bopv_doses_per_vial: Number(c.bopv_doses_per_vial || 20),
      total_days: Number(c.total_days || 6),
      target_divisor_days: Number(c.target_divisor_days || 4),
      wastage_alert_threshold_pct: Number(c.wastage_alert_threshold_pct ?? 15),
      vaccines_used: JSON.parse(String(c.vaccines_used_json || '["nOPV2","bOPV"]')),
      include_60_120m_in_total: Boolean(c.include_60_120m_in_total),
      include_lost_in_wastage: Boolean(c.include_lost_in_wastage),
      days: (daysMap.get(Number(c.id)) ?? []).map((d) => ({
        ...d,
        id: Number(d.id),
        campaign_id: Number(d.campaign_id),
        day_number: Number(d.day_number),
        is_locked: Boolean(d.is_locked)
      }))
    }));
    const years = yearsRows.map((y) => ({
      ...y,
      id: Number(y.id),
      year: Number(y.year),
      is_active: Boolean(y.is_active),
      is_default: Boolean(y.is_default),
      rounds: enrichedCampaigns.filter((c) => Number(c.campaign_year) === Number(y.year)).sort((a, b) => Number(a.round_number) - Number(b.round_number)).map((c) => ({
        campaign_id: Number(c.id),
        round_number: Number(c.round_number),
        round_label: String(c.round_label),
        code: String(c.code),
        name: String(c.name),
        status: String(c.round_status || c.status),
        is_active: Boolean(c.round_is_active),
        start_date: String(c.start_date),
        end_date: String(c.end_date),
        total_days: Number(c.total_days)
      }))
    }));
    const persistedActive = await getActiveCampaignPublicSummary(db);
    const defaultYear = years.find((y) => y.year === persistedActive.campaignYear) || years.find((y) => y.is_default) || years.find((y) => y.is_active) || years[0];
    const defaultCampaign = persistedActive.campaignId && enrichedCampaigns.find((c) => Number(c.id) === Number(persistedActive.campaignId)) || enrichedCampaigns.find(
      (c) => Number(c.campaign_year) === Number(defaultYear?.year) && c.status === "ACTIVE" && Number(c.round_number) === 1
    ) || enrichedCampaigns.find((c) => Number(c.campaign_year) === Number(defaultYear?.year) && Number(c.round_number) === 1) || enrichedCampaigns[0] || null;
    res.json({
      campaigns: enrichedCampaigns,
      years,
      defaultCampaignId: defaultCampaign ? Number(defaultCampaign.id) : null,
      defaultYear: defaultYear ? Number(defaultYear.year) : null,
      activeSelection: persistedActive
    });
  });
  router.get("/active-selection", requirePermission("campaign:read"), async (_req, res) => {
    const activeSelection = await getActiveCampaignPublicSummary(db);
    res.json({ activeSelection });
  });
  router.put("/active-selection", requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const { campaignId } = req.body ?? {};
    const cid = Number(campaignId);
    if (!cid) {
      res.status(400).json({ detail: "Valid campaignId is required." });
      return;
    }
    const row = await db.queryOne(
      `SELECT id, code, name, campaign_year, campaign_year_id, round_number, round_label FROM campaigns WHERE id = $1`,
      [cid]
    );
    if (!row) {
      res.status(404).json({ detail: "Campaign not found." });
      return;
    }
    const prevSelection = await getActiveCampaignPublicSummary(db);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const payload = {
      campaignId: row.id,
      campaignYear: row.campaign_year,
      roundNumber: row.round_number,
      roundLabel: row.round_label || `Round ${row.round_number}`,
      code: row.code
    };
    await db.transaction(async (tx) => {
      const existingSetting = await tx.queryOne(
        `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
      );
      if (existingSetting) {
        await tx.execute(
          `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
          [JSON.stringify(payload), actor.id, now]
        );
      } else {
        await tx.execute(
          `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
           VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
          [JSON.stringify(payload), "Persisted global active campaign year and round selection", actor.id, now]
        );
      }
      await tx.execute(`UPDATE campaign_years SET is_default = 0, updated_at = $1`, [now]);
      await tx.execute(`UPDATE campaign_years SET is_default = 1, updated_at = $1 WHERE year = $2`, [
        now,
        row.campaign_year
      ]);
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "ACTIVE_CAMPAIGN_SELECTION_UPDATED",
      entityType: "campaigns",
      entityId: row.id,
      beforeState: prevSelection,
      afterState: payload,
      req
    });
    const activeSelection = await getActiveCampaignPublicSummary(db);
    res.json({ ok: true, activeSelection });
  });
  router.get("/years", requireSettingVisible("campaignSettings"), requirePermission("campaign:read"), async (_req, res) => {
    const years = await db.query(
      `SELECT * FROM campaign_years ORDER BY year DESC`
    );
    const rounds = await db.query(
      `SELECT cr.*, c.code, c.name, c.start_date, c.end_date, c.total_days, c.campaign_year,
              (SELECT COALESCE(SUM(ct.total_planned_target), 0) FROM campaign_targets ct WHERE ct.campaign_id = c.id AND ct.settlement_id IS NULL) AS total_planned_target,
              (SELECT COUNT(*) FROM daily_reports dr WHERE dr.campaign_id = c.id AND dr.settlement_id IS NULL) AS total_reports,
              (SELECT COUNT(*) FROM daily_reports dr WHERE dr.campaign_id = c.id AND dr.settlement_id IS NULL AND dr.status = 'APPROVED') AS approved_reports
       FROM campaign_rounds cr
       JOIN campaigns c ON c.id = cr.campaign_id
       ORDER BY cr.round_number ASC`
    );
    res.json({
      years: years.map((y) => ({
        ...y,
        year: Number(y.year),
        is_active: Boolean(y.is_active),
        is_default: Boolean(y.is_default),
        rounds: rounds.filter((r) => Number(r.campaign_year_id) === Number(y.id)).map((r) => ({
          ...r,
          round_number: Number(r.round_number),
          is_active: Boolean(r.is_active),
          total_planned_target: Number(r.total_planned_target || 0),
          total_reports: Number(r.total_reports || 0),
          approved_reports: Number(r.approved_reports || 0)
        }))
      }))
    });
  });
  router.post("/years", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      year,
      name,
      status,
      isDefault,
      totalDays,
      targetDivisorDays,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      round1StartDate,
      round2StartDate
    } = req.body ?? {};
    const yearNum = Number(year);
    if (!Number.isInteger(yearNum) || yearNum < 2020 || yearNum > 2100) {
      res.status(400).json({ detail: "Valid integer campaign year (2020\u20132100) is required." });
      return;
    }
    const exists = await db.queryOne(`SELECT id FROM campaign_years WHERE year = $1`, [yearNum]);
    if (exists) {
      res.status(409).json({ detail: `Campaign year ${yearNum} already exists.` });
      return;
    }
    const validStatus = ["PLANNED", "ACTIVE", "COMPLETED", "ARCHIVED"].includes(String(status)) ? String(status) : "PLANNED";
    const created = await db.transaction(async (tx) => {
      const resCreated = await initializeYearAndRounds(tx, {
        year: yearNum,
        name: name ? String(name).trim() : `${yearNum} Polio SIA Campaign Year`,
        status: validStatus,
        isActive: validStatus !== "ARCHIVED",
        isDefault: Boolean(isDefault),
        createdBy: actor.id,
        totalDays: totalDays ? Number(totalDays) : 6,
        targetDivisorDays: targetDivisorDays ? Number(targetDivisorDays) : 4,
        nopv2DosesPerVial: nopv2DosesPerVial ? Number(nopv2DosesPerVial) : 50,
        bopvDosesPerVial: bopvDosesPerVial ? Number(bopvDosesPerVial) : 20,
        round1StartDate: round1StartDate ? String(round1StartDate) : void 0,
        round2StartDate: round2StartDate ? String(round2StartDate) : void 0
      });
      if (isDefault) {
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const r1 = await tx.queryOne(
          `SELECT id, code, campaign_year, round_number, round_label FROM campaigns WHERE id = $1`,
          [resCreated.round1CampaignId]
        );
        if (r1) {
          const selPayload = JSON.stringify({
            campaignId: r1.id,
            campaignYear: r1.campaign_year,
            roundNumber: r1.round_number,
            roundLabel: r1.round_label || `Round ${r1.round_number}`,
            code: r1.code
          });
          const existingSel = await tx.queryOne(
            `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
          );
          if (existingSel) {
            await tx.execute(
              `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
              [selPayload, actor.id, now]
            );
          } else {
            await tx.execute(
              `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
               VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
              [selPayload, "Persisted global active campaign year and round selection", actor.id, now]
            );
          }
        }
      }
      return resCreated;
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_YEAR_CREATED",
      entityType: "campaign_years",
      entityId: created.campaignYearId,
      afterState: { year: yearNum, status: validStatus, isDefault: Boolean(isDefault), ...created },
      req
    });
    if (validStatus === "ACTIVE" || isDefault) {
      void sendEmailNotification(db, {
        eventKey: "CAMPAIGN_YEAR_ACTIVATION",
        variables: {
          campaign_year: String(yearNum),
          campaign_round: "Round 1"
        },
        dedupKey: `year_act:${created.campaignYearId}:${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id
      }).catch(() => void 0);
    }
    res.status(201).json({
      id: created.campaignYearId,
      year: yearNum,
      round1CampaignId: created.round1CampaignId,
      round2CampaignId: created.round2CampaignId
    });
  });
  router.patch("/years/:yearId", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const yearId = Number(req.params.yearId);
    const existing = await db.queryOne(`SELECT * FROM campaign_years WHERE id = $1`, [yearId]);
    if (!existing) {
      res.status(404).json({ detail: "Campaign year not found." });
      return;
    }
    const { name, status, isActive, isDefault } = req.body ?? {};
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let syncedDefaultCampaignId = null;
    await db.transaction(async (tx) => {
      if (isDefault === true) {
        await tx.execute(`UPDATE campaign_years SET is_default = 0, updated_at = $1 WHERE id <> $2`, [now, yearId]);
      }
      await tx.execute(
        `UPDATE campaign_years SET
          name = COALESCE($1, name),
          status = COALESCE($2, status),
          is_active = COALESCE($3, is_active),
          is_default = COALESCE($4, is_default),
          updated_at = $5
         WHERE id = $6`,
        [
          name ? String(name).trim() : null,
          status && ["PLANNED", "ACTIVE", "COMPLETED", "ARCHIVED"].includes(String(status)) ? String(status) : null,
          isActive != null ? isActive ? 1 : 0 : isDefault === true ? 1 : null,
          isDefault != null ? isDefault ? 1 : 0 : null,
          now,
          yearId
        ]
      );
      if (isDefault === true) {
        const defaultRound = await tx.queryOne(
          `SELECT id, code, campaign_year, round_number, round_label
           FROM campaigns
           WHERE campaign_year = $1
           ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END ASC, round_number ASC, id ASC
           LIMIT 1`,
          [Number(existing.year)]
        );
        if (defaultRound) {
          syncedDefaultCampaignId = Number(defaultRound.id);
          const selPayload = JSON.stringify({
            campaignId: syncedDefaultCampaignId,
            campaignYear: Number(defaultRound.campaign_year),
            roundNumber: Number(defaultRound.round_number),
            roundLabel: defaultRound.round_label || `Round ${defaultRound.round_number}`,
            code: defaultRound.code
          });
          const existingSel = await tx.queryOne(
            `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
          );
          if (existingSel) {
            await tx.execute(
              `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
              [selPayload, actor.id, now]
            );
          } else {
            await tx.execute(
              `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
               VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
              [selPayload, "Persisted global active campaign year and round selection", actor.id, now]
            );
          }
        }
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_YEAR_UPDATED",
      entityType: "campaign_years",
      entityId: yearId,
      beforeState: existing,
      afterState: req.body,
      req
    });
    if (status === "ACTIVE" || isDefault === true || isActive === true) {
      void sendEmailNotification(db, {
        eventKey: "CAMPAIGN_YEAR_ACTIVATION",
        variables: {
          campaign_year: String(existing.year),
          campaign_round: "Round 1"
        },
        dedupKey: `year_act:${yearId}:${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id
      }).catch(() => void 0);
    }
    res.json({ ok: true, defaultCampaignId: syncedDefaultCampaignId });
  });
  router.patch("/:id/round-status", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const cid = Number(req.params.id);
    const existing = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [cid]);
    if (!existing) {
      res.status(404).json({ detail: "Campaign round not found." });
      return;
    }
    const { isActive, status, roundLabel, startDate, endDate } = req.body ?? {};
    const nextStatus = status && ["PLANNED", "ACTIVE", "COMPLETED", "ARCHIVED"].includes(String(status)) ? String(status) : isActive === true ? "ACTIVE" : isActive === false ? "ARCHIVED" : String(existing.status);
    const nextActive = isActive != null ? isActive ? 1 : 0 : nextStatus === "ARCHIVED" ? 0 : 1;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE campaigns SET
          status = $1,
          round_label = COALESCE($2, round_label),
          start_date = COALESCE($3, start_date),
          end_date = COALESCE($4, end_date),
          updated_at = $5
         WHERE id = $6`,
        [
          nextStatus,
          roundLabel ? String(roundLabel).trim() : null,
          startDate ? String(startDate) : null,
          endDate ? String(endDate) : null,
          now,
          cid
        ]
      );
      await tx.execute(
        `UPDATE campaign_rounds SET
          is_active = $1,
          status = $2,
          round_label = COALESCE($3, round_label),
          updated_at = $4
         WHERE campaign_id = $5`,
        [nextActive, nextStatus, roundLabel ? String(roundLabel).trim() : null, now, cid]
      );
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_ROUND_STATUS_UPDATED",
      entityType: "campaign_rounds",
      entityId: cid,
      beforeState: { status: existing.status, round_label: existing.round_label },
      afterState: { isActive: Boolean(nextActive), status: nextStatus, roundLabel, startDate, endDate },
      req
    });
    if (nextActive === 1 && (nextStatus === "ACTIVE" || isActive === true)) {
      void sendEmailNotification(db, {
        eventKey: "CAMPAIGN_ROUND_ACTIVATION",
        variables: {
          campaign_year: String(existing.campaign_year),
          campaign_round: String(roundLabel || existing.round_label || `Round ${existing.round_number}`)
        },
        dedupKey: `round_act:${cid}:${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id
      }).catch(() => void 0);
    }
    res.json({ ok: true, status: nextStatus, isActive: Boolean(nextActive) });
  });
  router.post("/", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      code,
      name,
      campaignYear,
      roundNumber,
      vaccinesUsed,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      totalDays,
      targetDivisorDays,
      include60120mInTotal,
      includeLostInWastage,
      wastageAlertThresholdPct,
      startDate,
      endDate,
      days
    } = req.body ?? {};
    if (!code || !name || !campaignYear || !roundNumber || !startDate || !endDate) {
      res.status(400).json({ detail: "code, name, campaignYear, roundNumber, startDate, and endDate are required." });
      return;
    }
    const exists = await db.queryOne(`SELECT id FROM campaigns WHERE code = $1`, [String(code).trim()]);
    if (exists) {
      res.status(409).json({ detail: "A campaign with this code already exists." });
      return;
    }
    const totalDaysNum = Math.max(1, Number(totalDays || 6));
    const divisorNum = Math.max(1, Number(targetDivisorDays || 4));
    const yrNum = Number(campaignYear);
    const rndNum = Number(roundNumber);
    const rndLabel = `Round ${rndNum}`;
    const campaignId = await db.transaction(async (tx) => {
      let yrRow = await tx.queryOne(`SELECT id FROM campaign_years WHERE year = $1`, [yrNum]);
      let campaignYearId;
      if (!yrRow) {
        campaignYearId = await tx.insertReturningId(
          `INSERT INTO campaign_years (year, name, status, is_active, is_default, created_by)
           VALUES ($1, $2, 'PLANNED', 1, 0, $3)`,
          [yrNum, `${yrNum} Polio SIA Campaign Year`, actor.id]
        );
      } else {
        campaignYearId = Number(yrRow.id);
      }
      const cid = await tx.insertReturningId(
        `INSERT INTO campaigns (
          code, name, campaign_year, campaign_year_id, round_number, round_label, vaccines_used_json,
          nopv2_doses_per_vial, bopv_doses_per_vial, total_days, target_divisor_days,
          include_60_120m_in_total, include_lost_in_wastage, wastage_alert_threshold_pct,
          start_date, end_date, status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'PLANNED', $17)`,
        [
          String(code).trim(),
          String(name).trim(),
          yrNum,
          campaignYearId,
          rndNum,
          rndLabel,
          JSON.stringify(Array.isArray(vaccinesUsed) && vaccinesUsed.length ? vaccinesUsed : ["nOPV2", "bOPV"]),
          Math.max(1, Number(nopv2DosesPerVial || 50)),
          Math.max(1, Number(bopvDosesPerVial || 20)),
          totalDaysNum,
          divisorNum,
          include60120mInTotal ? 1 : 0,
          includeLostInWastage ? 1 : 0,
          Number(wastageAlertThresholdPct || 15),
          String(startDate),
          String(endDate),
          actor.id
        ]
      );
      if (rndNum === 1 || rndNum === 2) {
        const roundLinkExists = await tx.queryOne(
          `SELECT id FROM campaign_rounds WHERE campaign_year_id = $1 AND round_number = $2`,
          [campaignYearId, rndNum]
        );
        if (!roundLinkExists) {
          await tx.execute(
            `INSERT INTO campaign_rounds (campaign_year_id, round_number, campaign_id, round_label, is_active, status)
             VALUES ($1, $2, $3, $4, 1, 'PLANNED')`,
            [campaignYearId, rndNum, cid, rndLabel]
          );
        }
      }
      if (Array.isArray(days) && days.length > 0) {
        for (const d of days) {
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
             VALUES ($1, $2, $3, $4, $5)`,
            [cid, Number(d.dayNumber), String(d.dayLabel), String(d.campaignDate), d.dayType === "MOP_UP" ? "MOP_UP" : "REGULAR"]
          );
        }
      } else {
        const start = /* @__PURE__ */ new Date(`${startDate}T00:00:00Z`);
        for (let i = 1; i <= totalDaysNum; i++) {
          const dt = new Date(start.getTime() + (i - 1) * 864e5).toISOString().slice(0, 10);
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
             VALUES ($1, $2, $3, $4, $5)`,
            [cid, i, `Day ${i}`, dt, i <= divisorNum ? "REGULAR" : "MOP_UP"]
          );
        }
      }
      await tx.execute(
        `INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target, created_by)
         SELECT $1, id, 0, $2 FROM woredas WHERE is_active = 1`,
        [cid, actor.id]
      );
      return cid;
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_CREATED",
      entityType: "campaigns",
      entityId: campaignId,
      afterState: { code, name, campaignYear, roundNumber },
      req
    });
    res.status(201).json({ id: campaignId });
  });
  router.put("/:id", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const cid = Number(req.params.id);
    const existing = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [cid]);
    if (!existing) {
      res.status(404).json({ detail: "Campaign not found." });
      return;
    }
    const {
      name,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      targetDivisorDays,
      include60120mInTotal,
      includeLostInWastage,
      wastageAlertThresholdPct,
      status
    } = req.body ?? {};
    await db.execute(
      `UPDATE campaigns SET
        name = COALESCE($1, name),
        nopv2_doses_per_vial = COALESCE($2, nopv2_doses_per_vial),
        bopv_doses_per_vial = COALESCE($3, bopv_doses_per_vial),
        target_divisor_days = COALESCE($4, target_divisor_days),
        include_60_120m_in_total = COALESCE($5, include_60_120m_in_total),
        include_lost_in_wastage = COALESCE($6, include_lost_in_wastage),
        wastage_alert_threshold_pct = COALESCE($7, wastage_alert_threshold_pct),
        status = COALESCE($8, status),
        updated_at = $9
       WHERE id = $10`,
      [
        name ? String(name).trim() : null,
        nopv2DosesPerVial != null ? Math.max(1, Number(nopv2DosesPerVial)) : null,
        bopvDosesPerVial != null ? Math.max(1, Number(bopvDosesPerVial)) : null,
        targetDivisorDays != null ? Math.max(1, Number(targetDivisorDays)) : null,
        include60120mInTotal != null ? include60120mInTotal ? 1 : 0 : null,
        includeLostInWastage != null ? includeLostInWastage ? 1 : 0 : null,
        wastageAlertThresholdPct != null ? Number(wastageAlertThresholdPct) : null,
        status || null,
        (/* @__PURE__ */ new Date()).toISOString(),
        cid
      ]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_UPDATED",
      entityType: "campaigns",
      entityId: cid,
      beforeState: existing,
      afterState: req.body,
      req
    });
    res.json({ ok: true });
  });
  router.put("/:id/days", requireSettingVisible("campaignSettings"), requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const cid = Number(req.params.id);
    const { days } = req.body ?? {};
    if (!Array.isArray(days) || days.length === 0) {
      res.status(400).json({ detail: "days array is required." });
      return;
    }
    await db.transaction(async (tx) => {
      for (const d of days) {
        if (d.id) {
          await tx.execute(
            `UPDATE campaign_days SET day_label = $1, campaign_date = $2, day_type = $3, is_locked = $4 WHERE id = $5 AND campaign_id = $6`,
            [String(d.dayLabel), String(d.campaignDate), d.dayType === "MOP_UP" ? "MOP_UP" : "REGULAR", d.isLocked ? 1 : 0, Number(d.id), cid]
          );
        } else {
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type, is_locked)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [cid, Number(d.dayNumber), String(d.dayLabel), String(d.campaignDate), d.dayType === "MOP_UP" ? "MOP_UP" : "REGULAR", d.isLocked ? 1 : 0]
          );
        }
      }
      await tx.execute(`UPDATE campaigns SET total_days = $1, updated_at = $2 WHERE id = $3`, [
        days.length,
        (/* @__PURE__ */ new Date()).toISOString(),
        cid
      ]);
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "CAMPAIGN_DAYS_CONFIGURED",
      entityType: "campaign_days",
      entityId: cid,
      afterState: { days },
      req
    });
    res.json({ ok: true });
  });
  router.get("/:id/targets", requireSettingVisible("campaignSettings"), requirePermission("campaign:read"), async (req, res) => {
    const user = req.authUser;
    const cid = Number(req.params.id);
    const campaign = await db.queryOne(
      `SELECT target_divisor_days FROM campaigns WHERE id = $1`,
      [cid]
    );
    if (!campaign) {
      res.status(404).json({ detail: "Campaign not found." });
      return;
    }
    const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
    const targets = await db.query(
      `SELECT ct.id, ct.campaign_id, ct.woreda_id, ct.settlement_id, ct.total_planned_target,
              ct.target_0_11m, ct.target_12_59m, ct.target_60_120m, ct.daily_target_override,
              w.name AS woreda_name, z.name AS zone_name, z.id AS zone_id, s.name AS settlement_name
       FROM campaign_targets ct
       JOIN woredas w ON w.id = ct.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = ct.settlement_id
       WHERE ct.campaign_id = $1 AND ${scope.sql}
       ORDER BY z.name, w.name, s.name`,
      [cid, ...scope.params]
    );
    res.json({
      targetDivisorDays: campaign.target_divisor_days,
      targets: targets.map((t) => ({
        ...t,
        computed_daily_target: t.daily_target_override != null ? Number(t.daily_target_override) : Number((Number(t.total_planned_target) / Math.max(1, Number(campaign.target_divisor_days))).toFixed(2))
      }))
    });
  });
  router.put("/:id/targets", requireSettingVisible("campaignSettings"), requirePermission("target:manage"), async (req, res) => {
    const actor = req.authUser;
    const cid = Number(req.params.id);
    const { items } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ detail: "items array is required." });
      return;
    }
    for (const item of items) {
      const woredaId = Number(item.woredaId);
      if (!await canAccessWoreda(db, actor, woredaId)) {
        res.status(403).json({ detail: `Geographical access denied for woredaId=${woredaId}` });
        return;
      }
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      for (const item of items) {
        const woredaId = Number(item.woredaId);
        const settlementId = item.settlementId ? Number(item.settlementId) : null;
        const total = Math.max(0, Number(item.totalPlannedTarget || 0));
        const existing = settlementId ? await tx.queryOne(
          `SELECT id FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id = $3`,
          [cid, woredaId, settlementId]
        ) : await tx.queryOne(
          `SELECT id FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id IS NULL`,
          [cid, woredaId]
        );
        if (existing) {
          await tx.execute(
            `UPDATE campaign_targets SET
              total_planned_target = $1,
              target_0_11m = $2,
              target_12_59m = $3,
              target_60_120m = $4,
              daily_target_override = $5,
              updated_at = $6
             WHERE id = $7`,
            [
              total,
              item.target0_11m ?? null,
              item.target12_59m ?? null,
              item.target60_120m ?? null,
              item.dailyTargetOverride ?? null,
              now,
              existing.id
            ]
          );
        } else {
          await tx.execute(
            `INSERT INTO campaign_targets (
              campaign_id, woreda_id, settlement_id, total_planned_target,
              target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              cid,
              woredaId,
              settlementId,
              total,
              item.target0_11m ?? null,
              item.target12_59m ?? null,
              item.target60_120m ?? null,
              item.dailyTargetOverride ?? null,
              actor.id,
              now
            ]
          );
        }
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "TARGETS_UPDATED",
      entityType: "campaign_targets",
      entityId: cid,
      afterState: { count: items.length },
      req
    });
    res.json({ ok: true, updated: items.length });
  });
  return router;
}

// server/routes/geography.ts
import express3 from "express";
function createGeographyRouter(db) {
  const router = express3.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.get("/regions", async (_req, res) => {
    const regions = await db.query(`SELECT id, code, name, is_active FROM regions WHERE is_active = 1 ORDER BY name`);
    res.json({ regions });
  });
  router.get("/zones", async (req, res) => {
    const user = req.authUser;
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const scope = buildWoredaScopeFilter(user, regionId ? 2 : 1, "w.id", "z.id", "z.region_id");
    const params = [];
    let where = "z.is_active = 1";
    if (regionId) {
      where += " AND z.region_id = $1";
      params.push(regionId);
    }
    const zones = await db.query(
      `SELECT DISTINCT z.id, z.region_id, z.code, z.name, z.zone_type, r.name AS region_name
       FROM zones z
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN woredas w ON w.zone_id = z.id
       WHERE ${where} AND ${scope.sql}
       ORDER BY z.name`,
      [...params, ...scope.params]
    );
    res.json({ zones });
  });
  router.get("/woredas", async (req, res) => {
    const user = req.authUser;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const params = [];
    let idx = 1;
    let where = "w.is_active = 1";
    if (zoneId) {
      where += ` AND w.zone_id = $${idx++}`;
      params.push(zoneId);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const woredas = await db.query(
      `SELECT w.id, w.zone_id, w.code, w.name, w.aliases_json, w.display_order,
              z.name AS zone_name, z.region_id, r.name AS region_name
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY COALESCE(w.display_order, 9999), w.name`,
      [...params, ...scope.params]
    );
    res.json({ woredas });
  });
  router.get("/settlements", async (req, res) => {
    const user = req.authUser;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const securityOnly = req.query.securityOnly === "true";
    const params = [];
    let idx = 1;
    let where = "s.is_active = 1";
    if (woredaId) {
      where += ` AND s.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (securityOnly) {
      where += " AND s.is_security_affected = 1";
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const settlements = await db.query(
      `SELECT s.id, s.woreda_id, s.code, s.name, s.kebele_name, s.latitude, s.longitude,
              s.coords_verified, s.is_security_affected,
              w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY z.name, w.name, s.name`,
      [...params, ...scope.params]
    );
    res.json({ settlements });
  });
  router.patch("/settlements/:id/coordinates", requirePermission("security_area:manage"), async (req, res) => {
    const user = req.authUser;
    const settlementId = Number(req.params.id);
    const { latitude, longitude, coordsVerified, kebeleName } = req.body ?? {};
    const sRow = await db.queryOne(
      `SELECT id, woreda_id FROM settlements WHERE id = $1`,
      [settlementId]
    );
    if (!sRow) {
      res.status(404).json({ detail: "Settlement not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, sRow.woreda_id)) {
      res.status(403).json({ detail: "Access denied outside your assigned geographical area." });
      return;
    }
    const lat = latitude != null && latitude !== "" ? Number(latitude) : null;
    const lng = longitude != null && longitude !== "" ? Number(longitude) : null;
    if (lat != null && (lat < 3 || lat > 15)) {
      res.status(400).json({ detail: "Latitude must be valid for Ethiopia/Oromia (3\xB0 to 15\xB0 N)." });
      return;
    }
    if (lng != null && (lng < 33 || lng > 48)) {
      res.status(400).json({ detail: "Longitude must be valid for Ethiopia/Oromia (33\xB0 to 48\xB0 E)." });
      return;
    }
    await db.execute(
      `UPDATE settlements SET latitude = $1, longitude = $2, coords_verified = $3, kebele_name = COALESCE($4, kebele_name), updated_at = $5 WHERE id = $6`,
      [lat, lng, coordsVerified && lat != null && lng != null ? 1 : 0, kebeleName || null, (/* @__PURE__ */ new Date()).toISOString(), settlementId]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "SETTLEMENT_COORDS_UPDATED",
      entityType: "settlements",
      entityId: settlementId,
      afterState: { latitude: lat, longitude: lng, coordsVerified },
      req
    });
    res.json({ ok: true });
  });
  return router;
}

// server/routes/imports.ts
import fs6 from "node:fs";
import path6 from "node:path";
import express5 from "express";
import ExcelJS2 from "exceljs";
import multer from "multer";

// server/routes/exportReports.ts
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
var REPORT_CATALOG = [
  { id: "daily_admin", title: "Daily Administrative Report", subtitle: "Day-by-day woreda vaccination, target, and workflow status" },
  { id: "campaign_cumulative", title: "Campaign Cumulative Summary", subtitle: "Cumulative campaign performance per woreda across all days" },
  { id: "annual_overview", title: "Combined Annual Overview (R1 + R2)", subtitle: "Combined Round 1 vs Round 2 annual performance comparison by zone" },
  { id: "regional_performance", title: "Regional Performance Report", subtitle: "Region-level targets, coverage, and reporting completeness" },
  { id: "zone_performance", title: "Zone Performance Report", subtitle: "Zone-by-zone targets, 0\u201359m & 60\u2013120m coverage rankings" },
  { id: "woreda_performance", title: "Woreda Performance Report", subtitle: "Woreda targets, approved vs provisional coverage, and completeness" },
  { id: "vaccine_accountability", title: "Vaccine Accountability Report", subtitle: "nOPV2 & bOPV opening, received, used, wastage, losses & balance" },
  { id: "security_affected_areas", title: "Security-Affected Areas Report", subtitle: "621+ security settlements, accessibility status & unreached pop." },
  { id: "surveillance", title: "Surveillance Report (AFP / AEFI)", subtitle: "AFP & AEFI alert counts, status, officers & follow-up notes" },
  { id: "social_mobilization", title: "Social Mobilization & Zero-Dose Report", subtitle: "Households visited, group discussions, IPC, zero-dose & under-vacc." },
  { id: "reporting_compliance", title: "Reporting Compliance Report", subtitle: "Expected vs submitted, approved, late, pending & missing reports" }
];
async function handleStructuredExport(db, req, res) {
  const user = req.authUser;
  const format = String(req.query.format || "xlsx").toLowerCase();
  const reportType = String(req.query.reportType || "campaign_cumulative");
  const campaignId = Number(req.query.campaignId || 1);
  const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
  const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
  const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;
  const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
  const clauses = [scope.sql];
  const geoParams = [...scope.params];
  let idx = scope.nextIndex;
  if (zoneId) {
    clauses.push(`z.id = $${idx++}`);
    geoParams.push(zoneId);
  }
  if (woredaId) {
    clauses.push(`w.id = $${idx++}`);
    geoParams.push(woredaId);
  }
  const geoWhere = clauses.join(" AND ");
  const campaign = await db.queryOne(`SELECT name, code, total_days FROM campaigns WHERE id = $1`, [campaignId]);
  const generatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const catalogEntry = REPORT_CATALOG.find((c) => c.id === reportType) || REPORT_CATALOG[1];
  let headers = [];
  let tableRows = [];
  if (reportType === "daily_admin") {
    const dayFilter = campaignDayId ? ` AND dr.campaign_day_id = $${idx++}` : "";
    const params = campaignDayId ? [campaignId, ...geoParams, campaignDayId] : [campaignId, ...geoParams];
    const rows = await db.query(
      `SELECT cd.day_label, cd.campaign_date, z.name AS zone_name, w.name AS woreda_name, dr.status,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COALESCE(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before, 0) AS a0_11,
              COALESCE(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before, 0) AS a12_59,
              COALESCE(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before, 0) AS a60_120,
              COALESCE(vt.teams_reported, 0) AS teams_reported
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccination_teams vt ON vt.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${geoWhere}${dayFilter}
       ORDER BY cd.day_number, z.name, w.name`,
      params
    );
    headers = ["Day", "Date", "Zone", "Woreda", "Status", "Planned Target", "0-11m", "12-59m", "Total 0-59m", "60-120m", "Teams"];
    tableRows = rows.map((r) => {
      const t059 = Number(r.a0_11) + Number(r.a12_59);
      return [String(r.day_label), String(r.campaign_date), String(r.zone_name), String(r.woreda_name), String(r.status), Number(r.planned_target), Number(r.a0_11), Number(r.a12_59), t059, Number(r.a60_120), Number(r.teams_reported)];
    });
  } else if (reportType === "regional_performance") {
    const rows = await db.query(
      `SELECT r.name AS region_name, COUNT(DISTINCT z.id) AS zones_count, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id JOIN zones z2 ON z2.id = w2.zone_id WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND z2.region_id = r.id), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
       FROM regions r JOIN zones z ON z.region_id = r.id JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY r.id, r.name ORDER BY r.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Region", "Zones", "Woredas", "Planned Target", "Vaccinated 0-59m", "Coverage %", "Vaccinated 60-120m", "Reports Submitted", "Approved"];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      return [String(r.region_name), Number(r.zones_count), Number(r.woredas_count), t, v, t > 0 ? Number((v / t * 100).toFixed(1)) : 0, Number(r.v60), Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === "zone_performance") {
    const rows = await db.query(
      `SELECT z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
       FROM zones z JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY z.id, z.name ORDER BY z.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woredas", "Planned Target", "Vaccinated 0-59m", "Coverage %", "Vaccinated 60-120m", "Reports Submitted", "Approved"];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      return [String(r.zone_name), Number(r.woredas_count), t, v, t > 0 ? Number((v / t * 100).toFixed(1)) : 0, Number(r.v60), Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === "woreda_performance") {
    const rows = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name, COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS app_v059
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woreda", "Planned Target", "Reported 0-59m", "Coverage %", "Approved 0-59m", "Approved Cov %", "Submitted Days", "Approved Days"];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      const av = Number(r.app_v059);
      return [String(r.zone_name), String(r.woreda_name), t, v, t > 0 ? Number((v / t * 100).toFixed(1)) : 0, av, t > 0 ? Number((av / t * 100).toFixed(1)) : 0, Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === "vaccine_accountability") {
    const rows = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name, cd.day_label, vi.vaccine_type, vi.doses_per_vial,
              vi.vials_opening, vi.vials_received, vi.vials_used, vi.vials_partially_used,
              vi.vials_returned_unused_good, vi.vials_broken, vi.vials_returned_bad_vvm, vi.vials_lost, vi.vials_closing,
              vi.computed_wastage_rate_pct, vi.discrepancy_flag
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${geoWhere}
       ORDER BY cd.day_number, z.name, w.name, vi.vaccine_type`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woreda", "Day", "Vaccine", "Opening", "Received", "Used", "Partial", "Ret Good", "Broken", "Bad VVM", "Lost", "Closing", "Wastage %", "Flag"];
    tableRows = rows.map((r) => [
      String(r.zone_name),
      String(r.woreda_name),
      String(r.day_label),
      String(r.vaccine_type),
      Number(r.vials_opening),
      Number(r.vials_received),
      Number(r.vials_used),
      Number(r.vials_partially_used),
      Number(r.vials_returned_unused_good),
      Number(r.vials_broken),
      Number(r.vials_returned_bad_vvm),
      Number(r.vials_lost),
      Number(r.vials_closing),
      r.computed_wastage_rate_pct != null ? Number(r.computed_wastage_rate_pct) : 0,
      Number(r.discrepancy_flag) ? "YES" : "NO"
    ]);
  } else if (reportType === "security_affected_areas") {
    const rows = await db.query(
      `SELECT saa.source_sn, z.name AS zone_name, w.name AS woreda_name, s.name AS settlement_name,
              saa.security_classification, saa.accessibility_status, saa.unreached_population,
              saa.responsible_officer_name, saa.operational_remarks
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${geoWhere}
       ORDER BY COALESCE(saa.source_sn, 99999), z.name, w.name, s.name`,
      [campaignId, ...geoParams]
    );
    headers = ["S.N", "Zone", "Woreda", "Settlement", "Classification", "Accessibility Status", "Unreached Pop", "Officer", "Remarks"];
    tableRows = rows.map((r) => [
      r.source_sn != null ? Number(r.source_sn) : "",
      String(r.zone_name),
      String(r.woreda_name),
      String(r.settlement_name),
      String(r.security_classification),
      String(r.accessibility_status),
      Number(r.unreached_population),
      String(r.responsible_officer_name || ""),
      String(r.operational_remarks || "")
    ]);
  } else if (reportType === "surveillance") {
    const rows = await db.query(
      `SELECT sa.reporting_date, z.name AS zone_name, w.name AS woreda_name, sa.alert_type,
              sa.alert_count, sa.status, sa.responsible_officer_name, sa.follow_up_notes
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${geoWhere}
       ORDER BY sa.reporting_date DESC, z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Date", "Zone", "Woreda", "Type", "Count", "Status", "Responsible Officer", "Follow-Up Notes"];
    tableRows = rows.map((r) => [
      String(r.reporting_date),
      String(r.zone_name),
      String(r.woreda_name),
      String(r.alert_type),
      Number(r.alert_count),
      String(r.status),
      String(r.responsible_officer_name || ""),
      String(r.follow_up_notes || "")
    ]);
  } else if (reportType === "social_mobilization") {
    const rows = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COALESCE(SUM(sm.households_visited), 0) AS hh,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS grp,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS ipc,
              COALESCE((SELECT SUM(zd.identified_count) FROM zero_dose_records zd WHERE zd.campaign_id = $1 AND zd.woreda_id = w.id), 0) AS zd_id,
              COALESCE((SELECT SUM(zd.vaccinated_count) FROM zero_dose_records zd WHERE zd.campaign_id = $1 AND zd.woreda_id = w.id), 0) AS zd_vacc,
              COALESCE((SELECT SUM(uv.identified_count) FROM under_vaccinated_records uv WHERE uv.campaign_id = $1 AND uv.woreda_id = w.id), 0) AS uv_id,
              COALESCE((SELECT SUM(uv.vaccinated_count) FROM under_vaccinated_records uv WHERE uv.campaign_id = $1 AND uv.woreda_id = w.id), 0) AS uv_vacc
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN social_mobilization_records sm ON sm.campaign_id = $1 AND sm.woreda_id = w.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woreda", "Households Visited", "Group Discussions", "Home IPC", "Zero-Dose ID", "Zero-Dose Vacc", "Under-Vacc ID", "Under-Vacc Vacc"];
    tableRows = rows.map((r) => [
      String(r.zone_name),
      String(r.woreda_name),
      Number(r.hh),
      Number(r.grp),
      Number(r.ipc),
      Number(r.zd_id),
      Number(r.zd_vacc),
      Number(r.uv_id),
      Number(r.uv_vacc)
    ]);
  } else if (reportType === "reporting_compliance") {
    const totalDays = Math.max(1, Number(campaign?.total_days || 6));
    const rows = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(CAST(dr.submitted_at AS TEXT), 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woreda", "Expected Days", "Submitted/Total", "Approved", "Pending", "Returned", "Draft", "Late", "Missing"];
    tableRows = rows.map((r) => {
      const sub = Number(r.total_reports) - Number(r.draft);
      return [
        String(r.zone_name),
        String(r.woreda_name),
        totalDays,
        sub,
        Number(r.approved),
        Number(r.pending),
        Number(r.returned),
        Number(r.draft),
        Number(r.late),
        Math.max(0, totalDays - sub)
      ];
    });
  } else if (reportType === "annual_overview") {
    const campMeta = await db.queryOne(`SELECT campaign_year FROM campaigns WHERE id = $1`, [campaignId]);
    const yearVal = Number(req.query.year || campMeta?.campaign_year || 2026);
    const rounds = await db.query(
      `SELECT id, round_number FROM campaigns WHERE campaign_year = $1 ORDER BY round_number ASC`,
      [yearVal]
    );
    const r1Id = rounds.find((r) => Number(r.round_number) === 1)?.id ?? -1;
    const r2Id = rounds.find((r) => Number(r.round_number) === 2)?.id ?? -1;
    const annualScope = buildWoredaScopeFilter(user, 3, "w.id", "z.id", "z.region_id");
    const annualClauses = [annualScope.sql];
    const annualParams = [...annualScope.params];
    let aIdx = annualScope.nextIndex;
    if (zoneId) {
      annualClauses.push(`z.id = $${aIdx++}`);
      annualParams.push(zoneId);
    }
    if (woredaId) {
      annualClauses.push(`w.id = $${aIdx++}`);
      annualParams.push(woredaId);
    }
    const rows = await db.query(
      `SELECT z.name AS zone_name,
              COALESCE((SELECT SUM(ct1.total_planned_target) FROM campaign_targets ct1 JOIN woredas w1 ON w1.id = ct1.woreda_id WHERE ct1.campaign_id = $1 AND ct1.settlement_id IS NULL AND w1.zone_id = z.id), 0) AS r1_target,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $2 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS r2_target,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $1 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r1_v059,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $2 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r2_v059
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.settlement_id IS NULL AND dr.campaign_id IN ($1, $2)
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${annualClauses.join(" AND ")}
       GROUP BY z.id, z.name ORDER BY z.name`,
      [r1Id, r2Id, ...annualParams]
    );
    headers = ["Zone", "R1 Target", "R1 Vacc 0-59m", "R1 Cov %", "R2 Target", "R2 Vacc 0-59m", "R2 Cov %", "Annual Combined Vacc"];
    tableRows = rows.map((r) => {
      const r1t = Number(r.r1_target || 0);
      const r1v = Number(r.r1_v059 || 0);
      const r2t = Number(r.r2_target || 0);
      const r2v = Number(r.r2_v059 || 0);
      return [
        String(r.zone_name),
        r1t,
        r1v,
        r1t > 0 ? Number((r1v / r1t * 100).toFixed(1)) : 0,
        r2t,
        r2v,
        r2t > 0 ? Number((r2v / r2t * 100).toFixed(1)) : 0,
        r1v + r2v
      ];
    });
  } else {
    const rows = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS days_reported,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS age_0_11m,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS age_12_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS age_60_120m,
              COALESCE(SUM(zd.vaccinated_count), 0) AS zero_dose_vaccinated,
              COALESCE(SUM(uv.vaccinated_count), 0) AS under_vacc_vaccinated,
              COALESCE(SUM(sm.households_visited), 0) AS households_visited
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN under_vaccinated_records uv ON uv.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ["Zone", "Woreda", "Planned Target", "Days Reported", "0-11m", "12-59m", "Total 0-59m", "60-120m", "Zero-Dose Vacc", "Under-Vacc", "HH Visited"];
    tableRows = rows.map((r) => [
      String(r.zone_name),
      String(r.woreda_name),
      Number(r.planned_target),
      Number(r.days_reported),
      Number(r.age_0_11m),
      Number(r.age_12_59m),
      Number(r.age_0_11m) + Number(r.age_12_59m),
      Number(r.age_60_120m),
      Number(r.zero_dose_vaccinated),
      Number(r.under_vacc_vaccinated),
      Number(r.households_visited)
    ]);
  }
  await recordAuditLog(db, {
    actorUserId: user.id,
    actorUsername: user.username,
    action: `EXPORT_${reportType.toUpperCase()}_${format.toUpperCase()}`,
    entityType: "campaigns",
    entityId: campaignId,
    afterState: { reportType, format, rowCount: tableRows.length },
    req
  });
  const fileSlug = `ohb_pcms_${campaign?.code || campaignId}_${reportType}_${generatedAt.slice(0, 10)}`;
  if (format === "csv") {
    const escapeCell = (v) => {
      const s = String(v ?? "");
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const metaLines = [
      `# Oromia Health Bureau (OHB) \u2014 ${catalogEntry.title}`,
      `# Campaign: ${campaign?.name || campaignId} | Generated: ${generatedAt}`
    ];
    const lines = [...metaLines, headers.map(escapeCell).join(","), ...tableRows.map((row) => row.map(escapeCell).join(","))];
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fileSlug}.csv"`);
    res.send(lines.join("\n"));
    return;
  }
  if (format === "pdf") {
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
    doc.setFontSize(13);
    doc.text(`Oromia Health Bureau (OHB) \u2014 ${catalogEntry.title}`, 40, 36);
    doc.setFontSize(8.5);
    doc.text(`Campaign: ${campaign?.name || campaignId} | Generated: ${generatedAt} | Records: ${tableRows.length}`, 40, 52);
    autoTable(doc, {
      startY: 64,
      head: [headers],
      body: tableRows,
      styles: { fontSize: 7 },
      headStyles: { fillColor: [72, 94, 169] }
    });
    const pdfBytes = Buffer.from(doc.output("arraybuffer"));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${fileSlug}.pdf"`);
    res.send(pdfBytes);
    return;
  }
  const wb = new ExcelJS.Workbook();
  const safeSheetName = catalogEntry.title.replace(/[*?:\\/[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Report";
  const ws = wb.addWorksheet(safeSheetName);
  ws.addRow([`Oromia Health Bureau (OHB) \u2014 ${catalogEntry.title}`]);
  ws.addRow([`Campaign: ${campaign?.name || campaignId}`, `Generated: ${generatedAt}`, `Rows: ${tableRows.length}`]);
  ws.addRow([]);
  ws.addRow(headers);
  for (const r of tableRows) {
    ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileSlug}.xlsx"`);
  res.send(Buffer.from(buf));
}

// server/routes/reports.ts
import express4 from "express";
function computeWastageRatePct(vials, dosesPerVial, dosesAdministered, includeLost) {
  const wastedVialCount = vials.vials_used + vials.vials_partially_used + vials.vials_broken + vials.vials_returned_bad_vvm + (includeLost ? vials.vials_lost : 0);
  const totalDosesIssued = wastedVialCount * dosesPerVial;
  if (totalDosesIssued <= 0) return 0;
  return Number(((totalDosesIssued - dosesAdministered) / totalDosesIssued * 100).toFixed(2));
}
function createReportsRouter(db) {
  const router = express4.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("dailyReports"));
  async function hydrateFullReport(reportId) {
    const header = await db.queryOne(
      `SELECT dr.*, c.name AS campaign_name, c.nopv2_doses_per_vial, c.bopv_doses_per_vial,
              c.target_divisor_days, c.include_60_120m_in_total, c.include_lost_in_wastage,
              c.wastage_alert_threshold_pct,
              cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              s.name AS settlement_name,
              cu.full_name AS created_by_name, su.full_name AS submitted_by_name,
              au.full_name AS approved_by_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              ct.daily_target_override
       FROM daily_reports dr
       JOIN campaigns c ON c.id = dr.campaign_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN settlements s ON s.id = dr.settlement_id
       LEFT JOIN users cu ON cu.id = dr.created_by
       LEFT JOIN users su ON su.id = dr.submitted_by
       LEFT JOIN users au ON au.id = dr.approved_by
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id AND ct.woreda_id = dr.woreda_id
         AND ((dr.settlement_id IS NULL AND ct.settlement_id IS NULL) OR ct.settlement_id = dr.settlement_id)
       WHERE dr.id = $1`,
      [reportId]
    );
    if (!header) return null;
    const vacc = await db.queryOne(`SELECT * FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
    const invRows = await db.query(`SELECT * FROM vaccine_inventory WHERE daily_report_id = $1`, [reportId]);
    const survRows = await db.query(`SELECT id, alert_type, alert_count, status, reporting_date FROM surveillance_alerts WHERE daily_report_id = $1`, [reportId]);
    const zeroDose = await db.queryOne(`SELECT * FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
    const underVacc = await db.queryOne(`SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
    const teams = await db.queryOne(`SELECT * FROM vaccination_teams WHERE daily_report_id = $1`, [reportId]);
    const socMob = await db.queryOne(`SELECT * FROM social_mobilization_records WHERE daily_report_id = $1`, [reportId]);
    const approvals = await db.query(
      `SELECT ra.*, u.full_name AS actor_name
       FROM report_approvals ra
       JOIN users u ON u.id = ra.actor_id
       WHERE ra.daily_report_id = $1
       ORDER BY ra.created_at DESC`,
      [reportId]
    );
    const corrections = await db.query(
      `SELECT rcr.*, req.full_name AS requested_by_name, rev.full_name AS reviewed_by_name
       FROM report_correction_requests rcr
       JOIN users req ON req.id = rcr.requested_by
       LEFT JOIN users rev ON rev.id = rcr.reviewed_by
       WHERE rcr.daily_report_id = $1
       ORDER BY rcr.created_at DESC`,
      [reportId]
    );
    const v0_59 = Number(vacc?.age_0_11m_vaccinated_before || 0) + Number(vacc?.age_0_11m_not_vaccinated_before || 0) + Number(vacc?.age_12_59m_vaccinated_before || 0) + Number(vacc?.age_12_59m_not_vaccinated_before || 0);
    const v60_120 = Number(vacc?.age_60_120m_vaccinated_before || 0) + Number(vacc?.age_60_120m_not_vaccinated_before || 0);
    const total0_120 = v0_59 + v60_120;
    const include60 = Boolean(header.include_60_120m_in_total);
    const numerator = include60 ? total0_120 : v0_59;
    const plannedTarget = Number(header.total_planned_target || 0);
    const dailyTarget = header.daily_target_override != null ? Number(header.daily_target_override) : Number((plannedTarget / Math.max(1, Number(header.target_divisor_days || 4))).toFixed(2));
    const dailyCoveragePct = dailyTarget > 0 ? Number((numerator / dailyTarget * 100).toFixed(2)) : 0;
    const totalCoveragePct = plannedTarget > 0 ? Number((numerator / plannedTarget * 100).toFixed(2)) : 0;
    return {
      ...header,
      is_locked: Boolean(header.is_locked),
      daily_target: dailyTarget,
      total_vaccinated_0_59m: v0_59,
      total_vaccinated_60_120m: v60_120,
      total_vaccinated_0_120m: total0_120,
      daily_coverage_pct: dailyCoveragePct,
      total_coverage_pct: totalCoveragePct,
      vaccination: vacc,
      vaccine_inventory: invRows,
      surveillance: survRows,
      zero_dose: zeroDose,
      under_vaccinated: underVacc,
      teams,
      social_mobilization: socMob,
      approvals,
      correction_requests: corrections
    };
  }
  router.get("/", requirePermission("daily_report:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const reportScope = req.query.reportScope ? String(req.query.reportScope) : null;
    const params = [];
    let idx = 1;
    let where = "1=1";
    if (campaignId) {
      where += ` AND dr.campaign_id = $${idx++}`;
      params.push(campaignId);
    }
    if (campaignDayId) {
      where += ` AND dr.campaign_day_id = $${idx++}`;
      params.push(campaignDayId);
    }
    if (zoneId) {
      where += ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    if (woredaId) {
      where += ` AND dr.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (status) {
      where += ` AND dr.status = $${idx++}`;
      params.push(status);
    }
    if (reportScope) {
      where += ` AND dr.report_scope = $${idx++}`;
      params.push(reportScope);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const rows = await db.query(
      `SELECT dr.id, dr.campaign_id, dr.campaign_day_id, dr.woreda_id, dr.settlement_id,
              dr.report_scope, dr.status, dr.version_number, dr.is_locked, dr.rejection_reason,
              dr.remarks, dr.submitted_by, dr.submitted_at, dr.approved_by, dr.approved_at, dr.updated_at,
              cd.day_number, cd.day_label, cd.campaign_date,
              w.name AS woreda_name, z.name AS zone_name, z.id AS zone_id, s.name AS settlement_name,
              c.target_divisor_days, c.include_60_120m_in_total,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COALESCE(vr.age_0_11m_vaccinated_before, 0) + COALESCE(vr.age_0_11m_not_vaccinated_before, 0) +
              COALESCE(vr.age_12_59m_vaccinated_before, 0) + COALESCE(vr.age_12_59m_not_vaccinated_before, 0) AS total_0_59m,
              COALESCE(vr.age_60_120m_vaccinated_before, 0) + COALESCE(vr.age_60_120m_not_vaccinated_before, 0) AS total_60_120m,
              COALESCE(vt.teams_expected_to_report, 0) AS teams_expected,
              COALESCE(vt.teams_reported, 0) AS teams_reported,
              COALESCE(zd.vaccinated_count, 0) AS zero_dose_vaccinated,
              COALESCE(sm.households_visited, 0) AS households_visited,
              su.full_name AS submitted_by_name, au.full_name AS approved_by_name
       FROM daily_reports dr
       JOIN campaigns c ON c.id = dr.campaign_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = dr.settlement_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id AND ct.woreda_id = dr.woreda_id
         AND ((dr.settlement_id IS NULL AND ct.settlement_id IS NULL) OR ct.settlement_id = dr.settlement_id)
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccination_teams vt ON vt.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       LEFT JOIN users su ON su.id = dr.submitted_by
       LEFT JOIN users au ON au.id = dr.approved_by
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, z.name, w.name, dr.id DESC`,
      [...params, ...scope.params]
    );
    const enriched = rows.map((r) => {
      const divisor = Math.max(1, Number(r.target_divisor_days || 4));
      const planned = Number(r.total_planned_target || 0);
      const dailyTarget = Number((planned / divisor).toFixed(2));
      const num = r.include_60_120m_in_total ? Number(r.total_0_59m) + Number(r.total_60_120m) : Number(r.total_0_59m);
      return {
        ...r,
        is_locked: Boolean(r.is_locked),
        daily_target: dailyTarget,
        daily_coverage_pct: dailyTarget > 0 ? Number((num / dailyTarget * 100).toFixed(2)) : 0
      };
    });
    res.json({ reports: enriched });
  });
  router.get("/summary", requirePermission("daily_report:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const campaign = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [campaignId]);
    if (!campaign) {
      res.status(404).json({ detail: "Campaign not found." });
      return;
    }
    let idx = 2;
    const params = [campaignId];
    let extraWhere = "";
    if (zoneId) {
      extraWhere = ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const rows = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COUNT(DISTINCT dr.id) AS reports_count,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports_count,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS age_0_11m_vacc,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS age_0_11m_unvacc,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS age_12_59m_vacc,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS age_12_59m_unvacc,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS age_60_120m_vacc,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS age_60_120m_unvacc,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'nOPV2' THEN vi.vials_used ELSE 0 END), 0) AS nopv2_used,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'nOPV2' THEN vi.vials_broken + vi.vials_lost ELSE 0 END), 0) AS nopv2_loss_broken,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'bOPV' THEN vi.vials_used ELSE 0 END), 0) AS bopv_used,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'bOPV' THEN vi.vials_broken + vi.vials_lost ELSE 0 END), 0) AS bopv_loss_broken,
              COALESCE(SUM(zd.vaccinated_count), 0) AS zero_dose_vaccinated,
              COALESCE(SUM(uv.vaccinated_count), 0) AS under_vacc_vaccinated,
              COALESCE(SUM(sm.households_visited), 0) AS households_visited
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccine_inventory vi ON vi.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN under_vaccinated_records uv ON uv.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       WHERE w.is_active = 1 ${extraWhere} AND ${scope.sql}
       GROUP BY w.id, w.name, z.id, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [...params, ...scope.params]
    );
    const summary = rows.map((r) => {
      const total0_59 = Number(r.age_0_11m_vacc) + Number(r.age_0_11m_unvacc) + Number(r.age_12_59m_vacc) + Number(r.age_12_59m_unvacc);
      const total60_120 = Number(r.age_60_120m_vacc) + Number(r.age_60_120m_unvacc);
      const numerator = campaign.include_60_120m_in_total ? total0_59 + total60_120 : total0_59;
      const planned = Number(r.total_planned_target || 0);
      return {
        ...r,
        total_vaccinated_0_59m: total0_59,
        total_vaccinated_60_120m: total60_120,
        total_vaccinated_0_120m: total0_59 + total60_120,
        cumulative_coverage_pct: planned > 0 ? Number((numerator / planned * 100).toFixed(2)) : 0
      };
    });
    res.json({ summary });
  });
  router.get("/:id", requirePermission("daily_report:read"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const full = await hydrateFullReport(reportId);
    if (!full) {
      res.status(404).json({ detail: "Daily report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, Number(full.woreda_id))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    res.json({ report: full });
  });
  async function saveReportBody(userId, existingReportId, body) {
    const campaign = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [body.campaignId]);
    if (!campaign) throw new Error("CAMPAIGN_NOT_FOUND");
    const cDay = await db.queryOne(
      `SELECT id, campaign_date, is_locked FROM campaign_days WHERE id = $1 AND campaign_id = $2`,
      [body.campaignDayId, body.campaignId]
    );
    if (!cDay) throw new Error("CAMPAIGN_DAY_NOT_FOUND");
    if (cDay.is_locked) throw new Error("CAMPAIGN_DAY_LOCKED");
    const v = body.vaccination;
    const total0_59 = Number(v.age_0_11m_vaccinated_before || 0) + Number(v.age_0_11m_not_vaccinated_before || 0) + Number(v.age_12_59m_vaccinated_before || 0) + Number(v.age_12_59m_not_vaccinated_before || 0);
    const total0_120 = total0_59 + Number(v.age_60_120m_vaccinated_before || 0) + Number(v.age_60_120m_not_vaccinated_before || 0);
    const dosesAdmin = campaign.include_60_120m_in_total ? total0_120 : total0_59;
    const includeLost = Boolean(campaign.include_lost_in_wastage);
    const threshold = Number(campaign.wastage_alert_threshold_pct || 15);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const warnings = [];
    if (body.zeroDose.vaccinated_count > body.zeroDose.identified_count) {
      warnings.push("Zero-dose vaccinated exceeds zero-dose identified.");
    }
    if (body.underVaccinated.vaccinated_count > body.underVaccinated.identified_count) {
      warnings.push("Under-vaccinated children vaccinated exceeds identified.");
    }
    if (body.teams.teams_reported > body.teams.teams_expected_to_report) {
      warnings.push("Teams reported exceeds teams expected to report.");
    }
    const reportId = await db.transaction(async (tx) => {
      let rid = existingReportId;
      if (!rid) {
        rid = await tx.insertReturningId(
          `INSERT INTO daily_reports (
            campaign_id, campaign_day_id, woreda_id, settlement_id, report_scope,
            status, remarks, created_by, updated_at
          ) VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8)`,
          [
            body.campaignId,
            body.campaignDayId,
            body.woredaId,
            body.settlementId ?? null,
            body.settlementId ? "SETTLEMENT_SECURITY" : "WOREDA",
            body.remarks ?? null,
            userId,
            now
          ]
        );
      } else {
        await tx.execute(
          `UPDATE daily_reports SET remarks = $1, status = CASE WHEN status = 'RETURNED' THEN 'DRAFT' ELSE status END, updated_at = $2 WHERE id = $3`,
          [body.remarks ?? null, now, rid]
        );
      }
      const existingVacc = await tx.queryOne(
        `SELECT id FROM vaccination_records WHERE daily_report_id = $1`,
        [rid]
      );
      if (existingVacc) {
        await tx.execute(
          `UPDATE vaccination_records SET
            age_0_11m_vaccinated_before = $1, age_0_11m_not_vaccinated_before = $2,
            age_12_59m_vaccinated_before = $3, age_12_59m_not_vaccinated_before = $4,
            age_60_120m_vaccinated_before = $5, age_60_120m_not_vaccinated_before = $6,
            updated_at = $7
           WHERE daily_report_id = $8`,
          [
            Math.max(0, Number(v.age_0_11m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_0_11m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_not_vaccinated_before || 0)),
            now,
            rid
          ]
        );
      } else {
        await tx.execute(
          `INSERT INTO vaccination_records (
            daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
            age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
            age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            rid,
            Math.max(0, Number(v.age_0_11m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_0_11m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_not_vaccinated_before || 0)),
            now
          ]
        );
      }
      for (const [vType, vData, dosesPerVial] of [
        ["nOPV2", body.nopv2, campaign.nopv2_doses_per_vial],
        ["bOPV", body.bopv, campaign.bopv_doses_per_vial]
      ]) {
        const opening = Math.max(0, Number(vData.vials_opening || 0));
        const received = Math.max(0, Number(vData.vials_received || 0));
        const distributed = Math.max(0, Number(vData.vials_distributed || 0));
        const used = Math.max(0, Number(vData.vials_used || 0));
        const partial = Math.max(0, Number(vData.vials_partially_used || 0));
        const retGood = Math.max(0, Number(vData.vials_returned_unused_good || 0));
        const broken = Math.max(0, Number(vData.vials_broken || 0));
        const badVvm = Math.max(0, Number(vData.vials_returned_bad_vvm || 0));
        const lost = Math.max(0, Number(vData.vials_lost || 0));
        const closing = opening + received - distributed - used - partial - retGood - broken - badVvm - lost;
        const wastage = computeWastageRatePct(
          { vials_used: used, vials_partially_used: partial, vials_broken: broken, vials_returned_bad_vvm: badVvm, vials_lost: lost },
          dosesPerVial,
          dosesAdmin,
          includeLost
        );
        const flagIssues = [];
        if (closing < 0) flagIssues.push("Negative closing stock balance");
        if (wastage > threshold || wastage < 0) flagIssues.push(`Unusual wastage rate (${wastage}%)`);
        const discFlag = flagIssues.length > 0 ? 1 : 0;
        const discNote = flagIssues.join("; ") || null;
        if (discFlag) warnings.push(`${vType}: ${discNote}`);
        const exInv = await tx.queryOne(
          `SELECT id FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
          [rid, vType]
        );
        if (exInv) {
          await tx.execute(
            `UPDATE vaccine_inventory SET
              doses_per_vial = $1, vials_opening = $2, vials_received = $3, vials_distributed = $4,
              vials_used = $5, vials_partially_used = $6, vials_returned_unused_good = $7,
              vials_broken = $8, vials_returned_bad_vvm = $9, vials_lost = $10,
              vials_closing = $11, computed_wastage_rate_pct = $12, discrepancy_flag = $13, discrepancy_note = $14, updated_at = $15
             WHERE id = $16`,
            [dosesPerVial, opening, received, distributed, used, partial, retGood, broken, badVvm, lost, closing, wastage, discFlag, discNote, now, exInv.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO vaccine_inventory (
              daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
              vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
              vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, discrepancy_note, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
            [rid, vType, dosesPerVial, opening, received, distributed, used, partial, retGood, broken, badVvm, lost, closing, wastage, discFlag, discNote, now]
          );
        }
      }
      for (const [aType, count] of [
        ["AFP", Math.max(0, Number(body.afpAlertsCount || 0))],
        ["AEFI", Math.max(0, Number(body.aefiAlertsCount || 0))]
      ]) {
        const exSurv = await tx.queryOne(
          `SELECT id FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
          [rid, aType]
        );
        if (exSurv) {
          await tx.execute(
            `UPDATE surveillance_alerts SET alert_count = $1, updated_at = $2 WHERE id = $3`,
            [count, now, exSurv.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO surveillance_alerts (
              daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
              alert_type, alert_count, reporting_date, status, created_by, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, aType, count, cDay.campaign_date, userId, now]
          );
        }
      }
      const exZd = await tx.queryOne(`SELECT id FROM zero_dose_records WHERE daily_report_id = $1`, [rid]);
      if (exZd) {
        await tx.execute(
          `UPDATE zero_dose_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, updated_at = $4 WHERE id = $5`,
          [Math.max(0, body.zeroDose.identified_count), Math.max(0, body.zeroDose.linked_count), Math.max(0, body.zeroDose.vaccinated_count), now, exZd.id]
        );
      } else {
        await tx.execute(
          `INSERT INTO zero_dose_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, recorded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, Math.max(0, body.zeroDose.identified_count), Math.max(0, body.zeroDose.linked_count), Math.max(0, body.zeroDose.vaccinated_count), userId, now]
        );
      }
      const exUv = await tx.queryOne(`SELECT id FROM under_vaccinated_records WHERE daily_report_id = $1`, [rid]);
      if (exUv) {
        await tx.execute(
          `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, updated_at = $4 WHERE id = $5`,
          [Math.max(0, body.underVaccinated.identified_count), Math.max(0, body.underVaccinated.linked_count), Math.max(0, body.underVaccinated.vaccinated_count), now, exUv.id]
        );
      } else {
        await tx.execute(
          `INSERT INTO under_vaccinated_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, recorded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, Math.max(0, body.underVaccinated.identified_count), Math.max(0, body.underVaccinated.linked_count), Math.max(0, body.underVaccinated.vaccinated_count), userId, now]
        );
      }
      if (!body.settlementId) {
        const exTm = await tx.queryOne(
          `SELECT id FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
          [body.campaignId, body.campaignDayId, body.woredaId]
        );
        if (exTm) {
          await tx.execute(
            `UPDATE vaccination_teams SET daily_report_id = $1, teams_deployed = $2, teams_expected_to_report = $3, teams_reported = $4, updated_at = $5 WHERE id = $6`,
            [rid, Math.max(0, body.teams.teams_deployed), Math.max(0, body.teams.teams_expected_to_report), Math.max(0, body.teams.teams_reported), now, exTm.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO vaccination_teams (
              daily_report_id, campaign_id, campaign_day_id, woreda_id,
              teams_deployed, teams_expected_to_report, teams_reported, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, Math.max(0, body.teams.teams_deployed), Math.max(0, body.teams.teams_expected_to_report), Math.max(0, body.teams.teams_reported), now]
          );
        }
        const exSm = await tx.queryOne(
          `SELECT id FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
          [body.campaignId, body.campaignDayId, body.woredaId]
        );
        if (exSm) {
          await tx.execute(
            `UPDATE social_mobilization_records SET daily_report_id = $1, households_visited = $2, caregivers_group_discussions = $3, caregivers_home_ipc = $4, updated_at = $5 WHERE id = $6`,
            [rid, Math.max(0, body.socialMobilization.households_visited), Math.max(0, body.socialMobilization.caregivers_group_discussions), Math.max(0, body.socialMobilization.caregivers_home_ipc), now, exSm.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO social_mobilization_records (
              daily_report_id, campaign_id, campaign_day_id, woreda_id,
              households_visited, caregivers_group_discussions, caregivers_home_ipc, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, Math.max(0, body.socialMobilization.households_visited), Math.max(0, body.socialMobilization.caregivers_group_discussions), Math.max(0, body.socialMobilization.caregivers_home_ipc), now]
          );
        }
      }
      return rid;
    });
    return { reportId, warnings };
  }
  router.post("/", requirePermission("daily_report:create"), async (req, res) => {
    const user = req.authUser;
    const body = req.body;
    if (!body?.campaignId || !body?.campaignDayId || !body?.woredaId) {
      res.status(400).json({ detail: "campaignId, campaignDayId, and woredaId are required." });
      return;
    }
    if (!await canAccessWoreda(db, user, Number(body.woredaId))) {
      res.status(403).json({ detail: "Cannot create a report outside your assigned geographical area." });
      return;
    }
    const dup = body.settlementId ? await db.queryOne(
      `SELECT id FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND settlement_id = $3`,
      [body.campaignId, body.campaignDayId, body.settlementId]
    ) : await db.queryOne(
      `SELECT id FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL`,
      [body.campaignId, body.campaignDayId, body.woredaId]
    );
    if (dup) {
      res.status(409).json({ detail: "A daily report already exists for this campaign day and geographical unit.", existingReportId: dup.id });
      return;
    }
    const roundState = await db.queryOne(
      `SELECT is_active FROM campaign_rounds WHERE campaign_id = $1`,
      [body.campaignId]
    );
    if (roundState && !roundState.is_active) {
      res.status(409).json({ detail: "This campaign round is currently deactivated and cannot accept new reports." });
      return;
    }
    const { reportId, warnings } = await saveReportBody(user.id, null, body);
    const full = await hydrateFullReport(reportId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_CREATED",
      entityType: "daily_reports",
      entityId: reportId,
      afterState: { woredaId: body.woredaId, campaignDayId: body.campaignDayId },
      req
    });
    if (body.afpAlertsCount > 0 || body.aefiAlertsCount > 0) {
      await notifyScopedReviewers(
        db,
        body.woredaId,
        ["SURVEILLANCE_OFFICER", "ZONE_COORDINATOR", "REGIONAL_COORDINATOR"],
        "Surveillance Alert Reported",
        `AFP (${body.afpAlertsCount}) / AEFI (${body.aefiAlertsCount}) alerts logged on report #${reportId}.`,
        "SURVEILLANCE",
        "daily_reports",
        reportId,
        user.id
      );
      if (body.afpAlertsCount > 0) {
        const woredaInfo = await db.queryOne(
          `SELECT w.name AS woreda_name, c.campaign_year, c.round_label, c.round_number
           FROM woredas w, campaigns c
           WHERE w.id = $1 AND c.id = $2`,
          [body.woredaId, body.campaignId]
        );
        void sendEmailNotification(db, {
          eventKey: "IMPORTANT_SYSTEM_ALERT",
          variables: {
            campaign_year: woredaInfo ? String(woredaInfo.campaign_year) : void 0,
            campaign_round: woredaInfo ? woredaInfo.round_label || `Round ${woredaInfo.round_number}` : void 0,
            alert_title: `AFP Surveillance Alert Reported (${woredaInfo?.woreda_name || "Woreda"})`,
            alert_severity: "CRITICAL",
            error_summary: `AFP alerts: ${body.afpAlertsCount}, AEFI alerts: ${body.aefiAlertsCount} on daily report #${reportId}. Immediate field investigation required.`
          },
          dedupKey: `report_afp:${reportId}`,
          triggeredByUserId: user.id
        }).catch(() => void 0);
      }
    }
    res.status(201).json({ report: full, warnings });
  });
  router.put("/:id", requirePermission("daily_report:update"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const existing = await db.queryOne(
      `SELECT id, woreda_id, status, is_locked FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!existing) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, existing.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (existing.is_locked || existing.status === "APPROVED") {
      res.status(409).json({ detail: "Approved reports are locked. Submit an authorized Correction Request to modify this record." });
      return;
    }
    if (existing.status === "SUBMITTED" || existing.status === "UNDER_REVIEW") {
      res.status(409).json({ detail: "Submitted reports cannot be edited directly unless returned for revision." });
      return;
    }
    const body = req.body;
    const roundState = await db.queryOne(
      `SELECT cr.is_active FROM daily_reports dr LEFT JOIN campaign_rounds cr ON cr.campaign_id = dr.campaign_id WHERE dr.id = $1`,
      [reportId]
    );
    if (roundState && roundState.is_active === 0) {
      res.status(409).json({ detail: "This campaign round is currently deactivated and locked for edits." });
      return;
    }
    const { warnings } = await saveReportBody(user.id, reportId, body);
    const full = await hydrateFullReport(reportId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_UPDATED",
      entityType: "daily_reports",
      entityId: reportId,
      beforeState: existing,
      afterState: { status: full?.status ?? existing.status },
      req
    });
    res.json({ report: full, warnings });
  });
  router.delete("/:id", requirePermission("daily_report:delete"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const existing = await db.queryOne(
      `SELECT id, woreda_id, status, is_locked FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!existing) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, existing.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (existing.is_locked || !["DRAFT", "RETURNED"].includes(existing.status)) {
      res.status(409).json({ detail: "Only DRAFT or RETURNED reports can be deleted." });
      return;
    }
    await db.execute(`DELETE FROM daily_reports WHERE id = $1`, [reportId]);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_DELETED",
      entityType: "daily_reports",
      entityId: reportId,
      beforeState: existing,
      req
    });
    res.json({ ok: true });
  });
  router.post("/:id/submit", requirePermission("daily_report:submit"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const full = await hydrateFullReport(reportId);
    if (!full) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    const woredaId = Number(full.woreda_id);
    if (!await canAccessWoreda(db, user, woredaId)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (!["DRAFT", "RETURNED"].includes(String(full.status))) {
      res.status(409).json({ detail: "Only DRAFT or RETURNED reports can be submitted." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const { note } = req.body ?? {};
    const countRow = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM report_submissions WHERE daily_report_id = $1`,
      [reportId]
    );
    const nextNum = Number(countRow?.cnt || 0) + 1;
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'SUBMITTED', submitted_by = $1, submitted_at = $2, rejection_reason = NULL, updated_at = $3 WHERE id = $4`,
        [user.id, now, now, reportId]
      );
      const subId = await tx.insertReturningId(
        `INSERT INTO report_submissions (daily_report_id, submission_number, submitted_by, submitted_at, snapshot_payload_json, submission_note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [reportId, nextNum, user.id, now, JSON.stringify(full), note || null]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'SUBMITTED', $3, $4, $5)`,
        [reportId, subId, user.id, user.roleCode, note || "Submitted for review"]
      );
    });
    await notifyScopedReviewers(
      db,
      woredaId,
      ["WOREDA_ADMIN", "ZONE_COORDINATOR", "REGIONAL_COORDINATOR", "REGIONAL_ADMIN"],
      "Daily Report Submitted",
      `${full.woreda_name} (${full.day_label}) submitted for approval.`,
      "APPROVAL",
      "daily_reports",
      reportId,
      user.id
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_SUBMITTED",
      entityType: "daily_reports",
      entityId: reportId,
      req
    });
    res.json({ report: await hydrateFullReport(reportId) });
  });
  router.post("/:id/reject", requirePermission("daily_report:review"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const { reason } = req.body ?? {};
    if (!reason || String(reason).trim().length < 5) {
      res.status(400).json({ detail: "A rejection reason (minimum 5 characters) is required." });
      return;
    }
    const report = await db.queryOne(
      `SELECT id, woreda_id, status, submitted_by, created_by FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, report.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(report.status)) {
      res.status(409).json({ detail: "Only submitted or under-review reports can be returned." });
      return;
    }
    const latestSub = await db.queryOne(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );
    if (!latestSub) {
      res.status(409).json({ detail: "No submission record found." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'RETURNED', rejection_reason = $1, reviewed_by = $2, reviewed_at = $3, updated_at = $4 WHERE id = $5`,
        [String(reason).trim(), user.id, now, now, reportId]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'RETURNED', $3, $4, $5)`,
        [reportId, latestSub.id, user.id, user.roleCode, String(reason).trim()]
      );
    });
    const notifyUid = report.submitted_by || report.created_by;
    if (notifyUid) {
      await createNotification(db, {
        recipientUserId: notifyUid,
        title: "Daily Report Returned for Revision",
        message: `Report #${reportId} was returned: ${String(reason).trim()}`,
        category: "RETURNED",
        relatedEntityType: "daily_reports",
        relatedEntityId: reportId
      });
    }
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_REJECTED",
      entityType: "daily_reports",
      entityId: reportId,
      afterState: { reason: String(reason).trim() },
      req
    });
    res.json({ report: await hydrateFullReport(reportId) });
  });
  router.post("/:id/approve", requirePermission("daily_report:approve"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const { comment } = req.body ?? {};
    const report = await db.queryOne(
      `SELECT id, woreda_id, status, submitted_by FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, report.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(report.status)) {
      res.status(409).json({ detail: "Only submitted or under-review reports can be approved." });
      return;
    }
    if (report.submitted_by === user.id) {
      res.status(403).json({ detail: "Segregation of duties violation: You cannot approve your own submission." });
      return;
    }
    const latestSub = await db.queryOne(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );
    if (!latestSub) {
      res.status(409).json({ detail: "No submission record found." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'APPROVED', is_locked = 1, approved_by = $1, approved_at = $2, updated_at = $3 WHERE id = $4`,
        [user.id, now, now, reportId]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'APPROVED', $3, $4, $5)`,
        [reportId, latestSub.id, user.id, user.roleCode, comment || "Approved and locked"]
      );
    });
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "DAILY_REPORT_APPROVED",
      entityType: "daily_reports",
      entityId: reportId,
      afterState: { status: "APPROVED", isLocked: true },
      req
    });
    res.json({ report: await hydrateFullReport(reportId) });
  });
  router.post("/:id/correction-requests", requirePermission("daily_report:correction_request"), async (req, res) => {
    const user = req.authUser;
    const reportId = Number(req.params.id);
    const { reason, proposedChanges } = req.body ?? {};
    if (!reason || !proposedChanges || typeof proposedChanges !== "object") {
      res.status(400).json({ detail: "Reason and proposedChanges object are required." });
      return;
    }
    const report = await db.queryOne(
      `SELECT id, woreda_id, status FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: "Report not found." });
      return;
    }
    if (!await canAccessWoreda(db, user, report.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    if (report.status !== "APPROVED") {
      res.status(409).json({ detail: "Correction requests apply only to APPROVED locked reports." });
      return;
    }
    const latestSub = await db.queryOne(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );
    const reqId = await db.transaction(async (tx) => {
      const id = await tx.insertReturningId(
        `INSERT INTO report_correction_requests (daily_report_id, requested_by, reason, proposed_changes_json, status)
         VALUES ($1, $2, $3, $4, 'PENDING')`,
        [reportId, user.id, String(reason).trim(), JSON.stringify(proposedChanges)]
      );
      if (latestSub) {
        await tx.execute(
          `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
           VALUES ($1, $2, 'CORRECTION_REQUESTED', $3, $4, $5)`,
          [reportId, latestSub.id, user.id, user.roleCode, String(reason).trim()]
        );
      }
      return id;
    });
    await notifyScopedReviewers(
      db,
      report.woreda_id,
      ["ZONE_COORDINATOR", "REGIONAL_COORDINATOR", "REGIONAL_ADMIN", "SUPER_ADMIN"],
      "Correction Request Submitted",
      `Authorized correction requested for locked report #${reportId}: ${String(reason).trim()}`,
      "APPROVAL",
      "daily_reports",
      reportId,
      user.id
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "CORRECTION_REQUESTED",
      entityType: "report_correction_requests",
      entityId: reqId,
      afterState: { reportId, reason, proposedChanges },
      req
    });
    res.status(201).json({ id: reqId });
  });
  router.post("/correction-requests/:reqId/resolve", requirePermission("daily_report:correction_approve"), async (req, res) => {
    const user = req.authUser;
    const reqId = Number(req.params.reqId);
    const { decision, reviewComment } = req.body ?? {};
    if (!["APPROVED", "REJECTED"].includes(decision)) {
      res.status(400).json({ detail: "decision must be APPROVED or REJECTED." });
      return;
    }
    const cr = await db.queryOne(`SELECT * FROM report_correction_requests WHERE id = $1`, [reqId]);
    if (!cr) {
      res.status(404).json({ detail: "Correction request not found." });
      return;
    }
    if (cr.status !== "PENDING") {
      res.status(409).json({ detail: "Correction request has already been resolved." });
      return;
    }
    if (cr.requested_by === user.id && user.roleCode !== "SUPER_ADMIN") {
      res.status(403).json({ detail: "Requester cannot approve their own correction request." });
      return;
    }
    const beforeReport = await hydrateFullReport(cr.daily_report_id);
    if (!beforeReport) {
      res.status(404).json({ detail: "Parent daily report not found." });
      return;
    }
    const woredaId = Number(beforeReport.woreda_id);
    if (!await canAccessWoreda(db, user, woredaId)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const latestSub = await db.queryOne(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [cr.daily_report_id]
    );
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (decision === "APPROVED") {
      const proposed = JSON.parse(cr.proposed_changes_json);
      const existingVacc = beforeReport.vaccination;
      const existingZd = beforeReport.zero_dose;
      const existingUv = beforeReport.under_vaccinated;
      const existingTm = beforeReport.teams;
      const existingSm = beforeReport.social_mobilization;
      const invArr = beforeReport.vaccine_inventory || [];
      const nopv2Inv = invArr.find((i) => String(i.vaccine_type) === "nOPV2") || {};
      const bopvInv = invArr.find((i) => String(i.vaccine_type) === "bOPV") || {};
      const survArr = beforeReport.surveillance || [];
      const afpCount = Number(survArr.find((s) => s.alert_type === "AFP")?.alert_count ?? 0);
      const aefiCount = Number(survArr.find((s) => s.alert_type === "AEFI")?.alert_count ?? 0);
      await saveReportBody(user.id, cr.daily_report_id, {
        campaignId: Number(beforeReport.campaign_id),
        campaignDayId: Number(beforeReport.campaign_day_id),
        woredaId,
        settlementId: beforeReport.settlement_id,
        remarks: proposed.remarks !== void 0 ? proposed.remarks : beforeReport.remarks,
        vaccination: {
          age_0_11m_vaccinated_before: proposed.vaccination?.age_0_11m_vaccinated_before ?? Number(existingVacc?.age_0_11m_vaccinated_before || 0),
          age_0_11m_not_vaccinated_before: proposed.vaccination?.age_0_11m_not_vaccinated_before ?? Number(existingVacc?.age_0_11m_not_vaccinated_before || 0),
          age_12_59m_vaccinated_before: proposed.vaccination?.age_12_59m_vaccinated_before ?? Number(existingVacc?.age_12_59m_vaccinated_before || 0),
          age_12_59m_not_vaccinated_before: proposed.vaccination?.age_12_59m_not_vaccinated_before ?? Number(existingVacc?.age_12_59m_not_vaccinated_before || 0),
          age_60_120m_vaccinated_before: proposed.vaccination?.age_60_120m_vaccinated_before ?? Number(existingVacc?.age_60_120m_vaccinated_before || 0),
          age_60_120m_not_vaccinated_before: proposed.vaccination?.age_60_120m_not_vaccinated_before ?? Number(existingVacc?.age_60_120m_not_vaccinated_before || 0)
        },
        nopv2: {
          vials_opening: proposed.nopv2?.vials_opening ?? Number(nopv2Inv.vials_opening || 0),
          vials_received: proposed.nopv2?.vials_received ?? Number(nopv2Inv.vials_received || 0),
          vials_distributed: proposed.nopv2?.vials_distributed ?? Number(nopv2Inv.vials_distributed || 0),
          vials_used: proposed.nopv2?.vials_used ?? Number(nopv2Inv.vials_used || 0),
          vials_partially_used: proposed.nopv2?.vials_partially_used ?? Number(nopv2Inv.vials_partially_used || 0),
          vials_returned_unused_good: proposed.nopv2?.vials_returned_unused_good ?? Number(nopv2Inv.vials_returned_unused_good || 0),
          vials_broken: proposed.nopv2?.vials_broken ?? Number(nopv2Inv.vials_broken || 0),
          vials_returned_bad_vvm: proposed.nopv2?.vials_returned_bad_vvm ?? Number(nopv2Inv.vials_returned_bad_vvm || 0),
          vials_lost: proposed.nopv2?.vials_lost ?? Number(nopv2Inv.vials_lost || 0)
        },
        bopv: {
          vials_opening: proposed.bopv?.vials_opening ?? Number(bopvInv.vials_opening || 0),
          vials_received: proposed.bopv?.vials_received ?? Number(bopvInv.vials_received || 0),
          vials_distributed: proposed.bopv?.vials_distributed ?? Number(bopvInv.vials_distributed || 0),
          vials_used: proposed.bopv?.vials_used ?? Number(bopvInv.vials_used || 0),
          vials_partially_used: proposed.bopv?.vials_partially_used ?? Number(bopvInv.vials_partially_used || 0),
          vials_returned_unused_good: proposed.bopv?.vials_returned_unused_good ?? Number(bopvInv.vials_returned_unused_good || 0),
          vials_broken: proposed.bopv?.vials_broken ?? Number(bopvInv.vials_broken || 0),
          vials_returned_bad_vvm: proposed.bopv?.vials_returned_bad_vvm ?? Number(bopvInv.vials_returned_bad_vvm || 0),
          vials_lost: proposed.bopv?.vials_lost ?? Number(bopvInv.vials_lost || 0)
        },
        afpAlertsCount: proposed.afpAlertsCount ?? afpCount,
        aefiAlertsCount: proposed.aefiAlertsCount ?? aefiCount,
        zeroDose: {
          identified_count: proposed.zeroDose?.identified_count ?? Number(existingZd?.identified_count || 0),
          linked_count: proposed.zeroDose?.linked_count ?? Number(existingZd?.linked_count || 0),
          vaccinated_count: proposed.zeroDose?.vaccinated_count ?? Number(existingZd?.vaccinated_count || 0)
        },
        underVaccinated: {
          identified_count: proposed.underVaccinated?.identified_count ?? Number(existingUv?.identified_count || 0),
          linked_count: proposed.underVaccinated?.linked_count ?? Number(existingUv?.linked_count || 0),
          vaccinated_count: proposed.underVaccinated?.vaccinated_count ?? Number(existingUv?.vaccinated_count || 0)
        },
        teams: {
          teams_deployed: proposed.teams?.teams_deployed ?? Number(existingTm?.teams_deployed || 0),
          teams_expected_to_report: proposed.teams?.teams_expected_to_report ?? Number(existingTm?.teams_expected_to_report || 0),
          teams_reported: proposed.teams?.teams_reported ?? Number(existingTm?.teams_reported || 0)
        },
        socialMobilization: {
          households_visited: proposed.socialMobilization?.households_visited ?? Number(existingSm?.households_visited || 0),
          caregivers_group_discussions: proposed.socialMobilization?.caregivers_group_discussions ?? Number(existingSm?.caregivers_group_discussions || 0),
          caregivers_home_ipc: proposed.socialMobilization?.caregivers_home_ipc ?? Number(existingSm?.caregivers_home_ipc || 0)
        }
      });
    }
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE report_correction_requests SET status = $1, reviewed_by = $2, reviewed_at = $3, review_comment = $4 WHERE id = $5`,
        [decision, user.id, now, reviewComment || null, reqId]
      );
      if (decision === "APPROVED") {
        await tx.execute(
          `UPDATE daily_reports SET status = 'APPROVED', is_locked = 1, version_number = version_number + 1, updated_at = $1 WHERE id = $2`,
          [now, cr.daily_report_id]
        );
      }
      if (latestSub) {
        await tx.execute(
          `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            cr.daily_report_id,
            latestSub.id,
            decision === "APPROVED" ? "CORRECTION_APPROVED" : "CORRECTION_REJECTED",
            user.id,
            user.roleCode,
            reviewComment || cr.reason
          ]
        );
      }
    });
    const afterReport = await hydrateFullReport(cr.daily_report_id);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: `CORRECTION_${decision}`,
      entityType: "daily_reports",
      entityId: cr.daily_report_id,
      beforeState: beforeReport,
      afterState: afterReport,
      req
    });
    res.json({ report: afterReport });
  });
  return router;
}

// server/routes/imports.ts
var maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_SIZE_MB || 25));
var uploadDir = path6.resolve(process.cwd(), process.env.UPLOAD_DIR || "./uploads");
if (!fs6.existsSync(uploadDir)) {
  fs6.mkdirSync(uploadDir, { recursive: true });
}
var upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUploadMb * 1024 * 1024 }
});
var stagedUploads = /* @__PURE__ */ new Map();
function cellText(val) {
  if (val == null) return "";
  if (typeof val === "object") {
    if ("result" in val && val.result !== void 0) return String(val.result);
    if ("formula" in val) return `=${val.formula}`;
    if ("text" in val && val.text !== void 0) return String(val.text);
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text).join("");
    }
  }
  return String(val);
}
function toInt(v) {
  if (!v) return 0;
  const s = v.trim();
  if (!s || s.startsWith("=") || s.includes("#REF!") || s.includes("#DIV/0!")) return 0;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}
function createImportsRouter(db) {
  const router = express5.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("importExport"));
  router.get("/history", requirePermission("import_export:read"), async (_req, res) => {
    const batches = await db.query(
      `SELECT ib.*, u.full_name AS uploaded_by_name, ru.full_name AS rolled_back_by_name, c.name AS campaign_name
       FROM import_batches ib
       LEFT JOIN users u ON u.id = ib.uploaded_by
       LEFT JOIN users ru ON ru.id = ib.rolled_back_by
       LEFT JOIN campaigns c ON c.id = ib.campaign_id
       ORDER BY ib.created_at DESC, ib.id DESC
       LIMIT 100`
    );
    res.json({
      batches: batches.map((b) => ({
        ...b,
        validation_summary: JSON.parse(String(b.validation_summary_json || "{}")),
        mapping: JSON.parse(String(b.mapping_json || "{}"))
      }))
    });
  });
  router.post("/upload", requirePermission("import_export:import"), upload.single("file"), async (req, res) => {
    const user = req.authUser;
    const file = req.file;
    const campaignId = Number(req.body?.campaignId || 1);
    if (!file) {
      res.status(400).json({ detail: "No CSV or Excel (.xlsx) file provided." });
      return;
    }
    const ext = file.originalname.toLowerCase().split(".").pop();
    const parsedRows = [];
    const sheetsSet = /* @__PURE__ */ new Set();
    const colsSet = /* @__PURE__ */ new Set();
    try {
      if (ext === "csv") {
        const text = file.buffer.toString("utf-8");
        const records = parseCsvRecords(text);
        records.forEach((rec, idx) => {
          const sheet = rec.worksheet_name?.trim() || "CSV_Default";
          sheetsSet.add(sheet);
          Object.keys(rec).forEach((k) => colsSet.add(k));
          parsedRows.push({
            rowNumber: Number(rec.source_row_number || idx + 2),
            worksheet: sheet,
            raw: rec
          });
        });
      } else if (ext === "xlsx") {
        const wb = new ExcelJS2.Workbook();
        await wb.xlsx.load(file.buffer);
        wb.eachSheet((ws) => {
          sheetsSet.add(ws.name);
          const colLetters = [];
          const maxCols = Math.min(ws.columnCount || 57, 65);
          for (let c = 1; c <= maxCols; c++) {
            const colName = `column_${ws.getColumn(c).letter}`;
            colLetters.push(colName);
            colsSet.add(colName);
          }
          ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            const raw = {
              worksheet_name: ws.name,
              source_row_number: String(rowNumber)
            };
            for (let c = 1; c <= maxCols; c++) {
              raw[`column_${ws.getColumn(c).letter}`] = cellText(row.getCell(c).value);
            }
            parsedRows.push({ rowNumber, worksheet: ws.name, raw });
          });
        });
      } else {
        res.status(400).json({ detail: "Unsupported file extension. Upload .csv or .xlsx files only." });
        return;
      }
    } catch (err) {
      void sendEmailNotification(db, {
        eventKey: "DATA_UPLOAD_FAILURE",
        variables: {
          file_name: file.originalname,
          error_summary: err.message
        },
        triggeredByUserId: user.id
      }).catch(() => void 0);
      res.status(400).json({ detail: `Failed to parse uploaded file: ${err.message}` });
      return;
    }
    const checksum = sha256Hex(file.buffer);
    const batchId = await db.insertReturningId(
      `INSERT INTO import_batches (
        campaign_id, uploaded_by, file_name, file_checksum_sha256, import_type, status, total_rows
      ) VALUES ($1, $2, $3, $4, 'WORKBOOK_UPLOAD', 'PENDING', $5)`,
      [campaignId, user.id, file.originalname, checksum, parsedRows.length]
    );
    const sheets = Array.from(sheetsSet);
    const columns = Array.from(colsSet);
    stagedUploads.set(batchId, {
      batchId,
      fileName: file.originalname,
      campaignId,
      sheets,
      columns,
      rows: parsedRows
    });
    const sheetStats = sheets.map((s) => {
      const sRows = parsedRows.filter((r) => r.worksheet === s);
      return {
        worksheet: s,
        rowCount: sRows.length,
        previewRows: sRows.slice(0, 12).map((r) => ({ rowNumber: r.rowNumber, ...r.raw }))
      };
    });
    res.status(201).json({
      batchId,
      fileName: file.originalname,
      totalRows: parsedRows.length,
      sheets: sheetStats,
      columns,
      defaultMapping: {
        zoneCol: "column_C",
        woredaCol: "column_D",
        regionCol: "column_B",
        targetCol: "column_F",
        age0_11VaccCol: "column_H",
        age0_11UnvaccCol: "column_I",
        age12_59VaccCol: "column_J",
        age12_59UnvaccCol: "column_K",
        age60_120VaccCol: "column_L",
        age60_120UnvaccCol: "column_M",
        nopv2RecCol: "column_Q",
        nopv2UsedCol: "column_R",
        nopv2PartCol: "column_S",
        nopv2RetGoodCol: "column_T",
        nopv2BrokenCol: "column_U",
        nopv2BadVvmCol: "column_V",
        nopv2LostCol: "column_W",
        bopvRecCol: "column_Y",
        bopvUsedCol: "column_Z",
        bopvPartCol: "column_AA",
        bopvRetGoodCol: "column_AB",
        bopvBrokenCol: "column_AC",
        bopvBadVvmCol: "column_AD",
        bopvLostCol: "column_AE",
        afpCol: "column_AG",
        aefiCol: "column_AH",
        hhVisitedCol: "column_AI",
        groupDiscCol: "column_AJ",
        homeIpcCol: "column_AK",
        zdIdCol: "column_AL",
        zdVaccCol: "column_AM",
        uvIdCol: "column_AN",
        uvVaccCol: "column_AO",
        teamsPlannedCol: "column_AP",
        teamsReportedCol: "column_AQ",
        remarksCol: "column_AR"
      }
    });
  });
  router.post("/:batchId/validate", requirePermission("import_export:import"), async (req, res) => {
    const user = req.authUser;
    const batchId = Number(req.params.batchId);
    const staged = stagedUploads.get(batchId);
    if (!staged) {
      res.status(404).json({ detail: "Staged upload expired or not found. Please upload the file again." });
      return;
    }
    const { selectedWorksheets, mapping } = req.body ?? {};
    const wsFilter = new Set(
      Array.isArray(selectedWorksheets) && selectedWorksheets.length > 0 ? selectedWorksheets.map(String) : ["Day1", "Day2", "Day3", "Day4", "Day5", "Day6"]
    );
    const woredas = await db.query(
      `SELECT w.id, w.name, z.id AS zone_id, z.name AS zone_name FROM woredas w JOIN zones z ON z.id = w.zone_id`
    );
    const woredaLookup = /* @__PURE__ */ new Map();
    for (const w of woredas) {
      woredaLookup.set(`${w.zone_name.toLowerCase()}::${w.name.toLowerCase()}`, {
        id: w.id,
        name: w.name,
        zoneName: w.zone_name
      });
    }
    const zoneCol = mapping?.zoneCol || "column_C";
    const woredaCol = mapping?.woredaCol || "column_D";
    const errors = [];
    const duplicates = [];
    const validPreview = [];
    const seenPerSheet = /* @__PURE__ */ new Set();
    for (const row of staged.rows) {
      if (!wsFilter.has(row.worksheet)) continue;
      if (row.worksheet === "Summary") {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: "SUMMARY_SHEET_SKIPPED",
          message: "Summary worksheet contains computed rollups/#REF! formulas and cannot be imported directly."
        });
        continue;
      }
      const rawZone = (row.raw[zoneCol] || "").trim();
      const rawWoreda = (row.raw[woredaCol] || "").trim();
      if (row.rowNumber <= 4 || rawZone === "" || rawWoreda === "" || /totals/i.test(row.raw.column_B || "")) {
        continue;
      }
      const brokenFormulaCols = Object.entries(row.raw).filter(([, v]) => typeof v === "string" && (v.includes("#REF!") || v.includes("#DIV/0!"))).map(([k]) => k);
      if (brokenFormulaCols.length > 0) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: "BROKEN_FORMULA",
          message: `Broken formula token (#REF! / #DIV/0!) in ${brokenFormulaCols.join(", ")}`
        });
      }
      const canonZone = resolveCanonicalZoneName(rawZone);
      const canonWoreda = resolveCanonicalWoredaName(rawWoreda);
      const wMatch = woredaLookup.get(`${canonZone.toLowerCase()}::${canonWoreda.toLowerCase()}`);
      if (!wMatch) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: "UNKNOWN_GEOGRAPHY",
          message: `Unrecognized Zone/Woreda "${rawZone} / ${rawWoreda}"`
        });
        continue;
      }
      if (!await canAccessWoreda(db, user, wMatch.id)) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: "GEO_SCOPE_DENIED",
          message: `You are not authorized to import data for ${canonZone} / ${canonWoreda}.`
        });
        continue;
      }
      const dupKey = `${row.worksheet}::${wMatch.id}`;
      if (seenPerSheet.has(dupKey)) {
        duplicates.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          zone: canonZone,
          woreda: canonWoreda
        });
        continue;
      }
      seenPerSheet.add(dupKey);
      const t059 = toInt(row.raw[mapping?.age0_11VaccCol || "column_H"]) + toInt(row.raw[mapping?.age0_11UnvaccCol || "column_I"]) + toInt(row.raw[mapping?.age12_59VaccCol || "column_J"]) + toInt(row.raw[mapping?.age12_59UnvaccCol || "column_K"]);
      validPreview.push({
        worksheet: row.worksheet,
        rowNumber: row.rowNumber,
        zone: canonZone,
        woreda: canonWoreda,
        woredaId: wMatch.id,
        total0_59m: t059
      });
    }
    await db.execute(
      `UPDATE import_batches SET
        status = 'VALIDATED', valid_rows = $1, error_rows = $2, duplicate_rows = $3,
        mapping_json = $4, validation_summary_json = $5
       WHERE id = $6`,
      [
        validPreview.length,
        errors.length,
        duplicates.length,
        JSON.stringify(mapping || {}),
        JSON.stringify({ errors: errors.slice(0, 100), duplicates }),
        batchId
      ]
    );
    if (errors.length > 0) {
      void sendEmailNotification(db, {
        eventKey: "DATA_UPLOAD_FAILURE",
        variables: {
          file_name: staged.fileName,
          error_summary: `${errors.length} validation error(s), ${duplicates.length} duplicate row(s). First error: ${errors[0].message}`
        },
        dedupKey: `upload_val_err:${batchId}`,
        triggeredByUserId: user.id
      }).catch(() => void 0);
    }
    res.json({
      batchId,
      validCount: validPreview.length,
      errorCount: errors.length,
      duplicateCount: duplicates.length,
      errors,
      duplicates,
      validPreview: validPreview.slice(0, 40)
    });
  });
  router.post("/:batchId/confirm", requirePermission("import_export:import"), async (req, res) => {
    const user = req.authUser;
    const batchId = Number(req.params.batchId);
    const staged = stagedUploads.get(batchId);
    if (!staged) {
      res.status(404).json({ detail: "Staged batch not found or already finalized." });
      return;
    }
    const { selectedWorksheets, mapping, allowPartialWithErrors } = req.body ?? {};
    const wsFilter = new Set(
      Array.isArray(selectedWorksheets) && selectedWorksheets.length > 0 ? selectedWorksheets.map(String) : ["Day1", "Day2", "Day3", "Day4", "Day5", "Day6"]
    );
    const batchRow = await db.queryOne(
      `SELECT error_rows, duplicate_rows FROM import_batches WHERE id = $1`,
      [batchId]
    );
    if ((Number(batchRow?.error_rows || 0) > 0 || Number(batchRow?.duplicate_rows || 0) > 0) && !allowPartialWithErrors) {
      res.status(409).json({
        detail: "Validation found errors or duplicate rows. Review the error report and explicitly confirm partial import if intended."
      });
      return;
    }
    const campaign = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [staged.campaignId]);
    if (!campaign) {
      res.status(404).json({ detail: "Target campaign not found." });
      return;
    }
    const days = await db.query(
      `SELECT id, day_number, campaign_date FROM campaign_days WHERE campaign_id = $1`,
      [campaign.id]
    );
    const dayByNumber = new Map(days.map((d) => [d.day_number, d]));
    const woredas = await db.query(
      `SELECT w.id, w.name, z.name AS zone_name FROM woredas w JOIN zones z ON z.id = w.zone_id`
    );
    const woredaLookup = /* @__PURE__ */ new Map();
    for (const w of woredas) {
      woredaLookup.set(`${w.zone_name.toLowerCase()}::${w.name.toLowerCase()}`, w.id);
    }
    const m = mapping || {};
    const zoneCol = m.zoneCol || "column_C";
    const woredaCol = m.woredaCol || "column_D";
    const seenKeys = /* @__PURE__ */ new Set();
    let importedCount = 0;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      for (const row of staged.rows) {
        if (!wsFilter.has(row.worksheet) || row.worksheet === "Summary") continue;
        const dayMatch = row.worksheet.match(/day\s*(\d+)/i);
        const dayNum = dayMatch ? Number(dayMatch[1]) : 1;
        const cDay = dayByNumber.get(dayNum);
        if (!cDay) continue;
        const rawZone = (row.raw[zoneCol] || "").trim();
        const rawWoreda = (row.raw[woredaCol] || "").trim();
        if (row.rowNumber <= 4 || !rawZone || !rawWoreda || /totals/i.test(row.raw.column_B || "")) continue;
        const wId = woredaLookup.get(
          `${resolveCanonicalZoneName(rawZone).toLowerCase()}::${resolveCanonicalWoredaName(rawWoreda).toLowerCase()}`
        );
        if (!wId) continue;
        if (!await canAccessWoreda(db, user, wId)) continue;
        const key = `${cDay.id}::${wId}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const targetVal = toInt(row.raw[m.targetCol || "column_F"]);
        if (targetVal > 0) {
          await tx.execute(
            `UPDATE campaign_targets SET total_planned_target = $1, updated_at = $2 WHERE campaign_id = $3 AND woreda_id = $4 AND settlement_id IS NULL`,
            [targetVal, now, campaign.id, wId]
          );
        }
        const existingReport = await tx.queryOne(
          `SELECT id, is_locked FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL`,
          [campaign.id, cDay.id, wId]
        );
        if (existingReport?.is_locked) continue;
        let reportId = existingReport?.id;
        if (!reportId) {
          reportId = await tx.insertReturningId(
            `INSERT INTO daily_reports (
              campaign_id, campaign_day_id, woreda_id, report_scope, status, remarks, import_batch_id, created_by, updated_at
            ) VALUES ($1, $2, $3, 'WOREDA', 'DRAFT', $4, $5, $6, $7)`,
            [campaign.id, cDay.id, wId, row.raw[m.remarksCol || "column_AR"] || null, batchId, user.id, now]
          );
        }
        const a0v = toInt(row.raw[m.age0_11VaccCol || "column_H"]);
        const a0u = toInt(row.raw[m.age0_11UnvaccCol || "column_I"]);
        const a12v = toInt(row.raw[m.age12_59VaccCol || "column_J"]);
        const a12u = toInt(row.raw[m.age12_59UnvaccCol || "column_K"]);
        const a60v = toInt(row.raw[m.age60_120VaccCol || "column_L"]);
        const a60u = toInt(row.raw[m.age60_120UnvaccCol || "column_M"]);
        const adminDoses = campaign.include_60_120m_in_total ? a0v + a0u + a12v + a12u + a60v + a60u : a0v + a0u + a12v + a12u;
        await tx.execute(`DELETE FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO vaccination_records (
            daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
            age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
            age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [reportId, a0v, a0u, a12v, a12u, a60v, a60u, now]
        );
        await tx.execute(`DELETE FROM vaccine_inventory WHERE daily_report_id = $1`, [reportId]);
        for (const [vType, dPerVial, rec, used, part, retG, brk, bad, lost] of [
          [
            "nOPV2",
            campaign.nopv2_doses_per_vial,
            toInt(row.raw[m.nopv2RecCol || "column_Q"]),
            toInt(row.raw[m.nopv2UsedCol || "column_R"]),
            toInt(row.raw[m.nopv2PartCol || "column_S"]),
            toInt(row.raw[m.nopv2RetGoodCol || "column_T"]),
            toInt(row.raw[m.nopv2BrokenCol || "column_U"]),
            toInt(row.raw[m.nopv2BadVvmCol || "column_V"]),
            toInt(row.raw[m.nopv2LostCol || "column_W"])
          ],
          [
            "bOPV",
            campaign.bopv_doses_per_vial,
            toInt(row.raw[m.bopvRecCol || "column_Y"]),
            toInt(row.raw[m.bopvUsedCol || "column_Z"]),
            toInt(row.raw[m.bopvPartCol || "column_AA"]),
            toInt(row.raw[m.bopvRetGoodCol || "column_AB"]),
            toInt(row.raw[m.bopvBrokenCol || "column_AC"]),
            toInt(row.raw[m.bopvBadVvmCol || "column_AD"]),
            toInt(row.raw[m.bopvLostCol || "column_AE"])
          ]
        ]) {
          const closing = rec - used - part - retG - brk - bad - lost;
          const wastage = computeWastageRatePct(
            { vials_used: used, vials_partially_used: part, vials_broken: brk, vials_returned_bad_vvm: bad, vials_lost: lost },
            dPerVial,
            adminDoses,
            Boolean(campaign.include_lost_in_wastage)
          );
          await tx.execute(
            `INSERT INTO vaccine_inventory (
              daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
              vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
              vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
            ) VALUES ($1,$2,$3,0,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [reportId, vType, dPerVial, rec, used, part, retG, brk, bad, lost, closing, wastage, closing < 0 ? 1 : 0, now]
          );
        }
        await tx.execute(`DELETE FROM surveillance_alerts WHERE daily_report_id = $1`, [reportId]);
        for (const [aType, count] of [
          ["AFP", toInt(row.raw[m.afpCol || "column_AG"])],
          ["AEFI", toInt(row.raw[m.aefiCol || "column_AH"])]
        ]) {
          await tx.execute(
            `INSERT INTO surveillance_alerts (
              daily_report_id, campaign_id, campaign_day_id, woreda_id, alert_type, alert_count,
              reporting_date, status, created_by, import_batch_id, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,$10)`,
            [reportId, campaign.id, cDay.id, wId, aType, count, cDay.campaign_date, user.id, batchId, now]
          );
        }
        await tx.execute(`DELETE FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO zero_dose_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, identified_count, linked_count,
            vaccinated_count, recorded_by, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9)`,
          [reportId, campaign.id, cDay.id, wId, toInt(row.raw[m.zdIdCol || "column_AL"]), toInt(row.raw[m.zdVaccCol || "column_AM"]), user.id, batchId, now]
        );
        await tx.execute(`DELETE FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO under_vaccinated_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, identified_count, linked_count,
            vaccinated_count, recorded_by, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9)`,
          [reportId, campaign.id, cDay.id, wId, toInt(row.raw[m.uvIdCol || "column_AN"]), toInt(row.raw[m.uvVaccCol || "column_AO"]), user.id, batchId, now]
        );
        await tx.execute(`DELETE FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`, [
          campaign.id,
          cDay.id,
          wId
        ]);
        const tPlan = toInt(row.raw[m.teamsPlannedCol || "column_AP"]);
        const tRep = toInt(row.raw[m.teamsReportedCol || "column_AQ"]);
        await tx.execute(
          `INSERT INTO vaccination_teams (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, teams_deployed,
            teams_expected_to_report, teams_reported, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8)`,
          [reportId, campaign.id, cDay.id, wId, tPlan, tRep, batchId, now]
        );
        await tx.execute(`DELETE FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`, [
          campaign.id,
          cDay.id,
          wId
        ]);
        await tx.execute(
          `INSERT INTO social_mobilization_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, households_visited,
            caregivers_group_discussions, caregivers_home_ipc, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            reportId,
            campaign.id,
            cDay.id,
            wId,
            toInt(row.raw[m.hhVisitedCol || "column_AI"]),
            toInt(row.raw[m.groupDiscCol || "column_AJ"]),
            toInt(row.raw[m.homeIpcCol || "column_AK"]),
            batchId,
            now
          ]
        );
        importedCount++;
      }
      await tx.execute(
        `UPDATE import_batches SET status = $1, valid_rows = $2, completed_at = $3 WHERE id = $4`,
        [Number(batchRow?.error_rows || 0) > 0 ? "PARTIAL" : "IMPORTED", importedCount, now, batchId]
      );
    });
    stagedUploads.delete(batchId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "IMPORT_CONFIRMED",
      entityType: "import_batches",
      entityId: batchId,
      afterState: { importedCount },
      req
    });
    const campMeta = await db.queryOne(
      `SELECT campaign_year, round_label, round_number FROM campaigns WHERE id = $1`,
      [campaign.id]
    );
    void sendEmailNotification(db, {
      eventKey: "NEW_CAMPAIGN_DATA_UPLOAD",
      variables: {
        campaign_year: campMeta ? String(campMeta.campaign_year) : "",
        campaign_round: campMeta ? campMeta.round_label || `Round ${campMeta.round_number}` : "",
        file_name: staged.fileName,
        imported_count: importedCount
      },
      dedupKey: `upload_ok:${batchId}`,
      triggeredByUserId: user.id
    }).catch(() => void 0);
    res.json({ ok: true, importedCount });
  });
  router.post("/:batchId/rollback", requirePermission("import_export:rollback"), async (req, res) => {
    const user = req.authUser;
    const batchId = Number(req.params.batchId);
    const batch = await db.queryOne(
      `SELECT id, status, import_type FROM import_batches WHERE id = $1`,
      [batchId]
    );
    if (!batch) {
      res.status(404).json({ detail: "Import batch not found." });
      return;
    }
    if (batch.import_type === "BASELINE_MASTER_SEED") {
      res.status(400).json({ detail: "Baseline geographical master seed batch cannot be rolled back." });
      return;
    }
    if (batch.status === "ROLLED_BACK") {
      res.status(409).json({ detail: "Import batch has already been rolled back." });
      return;
    }
    const lockedCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM daily_reports WHERE import_batch_id = $1 AND is_locked = 1`,
      [batchId]
    );
    if (Number(lockedCount?.cnt || 0) > 0) {
      res.status(409).json({ detail: "Cannot rollback batch because one or more imported reports have been approved and locked." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(`DELETE FROM vaccination_teams WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM social_mobilization_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM surveillance_alerts WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM zero_dose_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM under_vaccinated_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM daily_reports WHERE import_batch_id = $1 AND is_locked = 0`, [batchId]);
      await tx.execute(
        `UPDATE import_batches SET status = 'ROLLED_BACK', rolled_back_at = $1, rolled_back_by = $2 WHERE id = $3`,
        [now, user.id, batchId]
      );
    });
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: "IMPORT_ROLLED_BACK",
      entityType: "import_batches",
      entityId: batchId,
      req
    });
    res.json({ ok: true });
  });
  router.get("/export-catalog", requirePermission("import_export:export"), (_req, res) => {
    res.json({ reports: REPORT_CATALOG });
  });
  router.get("/export", requirePermission("import_export:export"), async (req, res, next) => {
    try {
      await handleStructuredExport(db, req, res);
    } catch (err) {
      next(err);
    }
  });
  return router;
}

// server/routes/modules.ts
import express6 from "express";

// server/routes/commandCenter.ts
function buildGeoFilterClause(user, startIdx, regionId, zoneId, woredaId, allowedOldWoredaIds = null) {
  const scope = buildWoredaScopeFilter(user, startIdx, "w.id", "z.id", "z.region_id");
  const clauses = [scope.sql];
  const params = [...scope.params];
  let idx = scope.nextIndex;
  if (regionId) {
    clauses.push(`z.region_id = $${idx++}`);
    params.push(regionId);
  }
  if (zoneId) {
    clauses.push(`z.id = $${idx++}`);
    params.push(zoneId);
  }
  if (woredaId) {
    clauses.push(`w.id = $${idx++}`);
    params.push(woredaId);
  }
  if (allowedOldWoredaIds !== null) {
    if (allowedOldWoredaIds.length === 0) {
      clauses.push("1 = 0");
    } else {
      const ph = allowedOldWoredaIds.map(() => `$${idx++}`).join(", ");
      clauses.push(`w.id IN (${ph})`);
      params.push(...allowedOldWoredaIds);
    }
  }
  return { sql: clauses.join(" AND "), params, nextIndex: idx };
}
async function resolveStructureSelection(db, user, rawStructure, zoneTownCity, administration, newUnitId) {
  const up = String(rawStructure || "OLD").trim().toUpperCase();
  const isNew = up === "NEW" || up === "NEW_OROMIA";
  if (!isNew) {
    const oldStruct = await db.queryOne(
      `SELECT version, source_checksum FROM administrative_structures WHERE code = 'OLD_OROMIA'`
    );
    const oldCounts = await db.queryOne(
      `SELECT COUNT(*) AS total_units, COUNT(DISTINCT zone_id) AS zones_count FROM woredas WHERE is_active = 1`
    );
    return {
      isNew: false,
      allowedOldWoredaIds: null,
      units: [],
      structureMeta: {
        code: "OLD",
        structureCode: "OLD_OROMIA",
        name: "Old Oromia Administrative Structure",
        version: oldStruct?.version || `OLD-${Number(oldCounts?.total_units || 0)}`,
        sourceChecksum: oldStruct?.source_checksum || null,
        totalUnits: Number(oldCounts?.total_units || 0),
        zonesCount: Number(oldCounts?.zones_count || 0),
        administrationsCount: Number(oldCounts?.zones_count || 0),
        mappedUnitsCount: Number(oldCounts?.total_units || 0),
        unmappedUnitsCount: 0
      }
    };
  }
  const newStruct = await db.queryOne(
    `SELECT id, version, source_checksum FROM administrative_structures WHERE code = 'NEW_OROMIA'`
  );
  if (!newStruct) {
    return {
      isNew: true,
      allowedOldWoredaIds: [],
      units: [],
      structureMeta: {
        code: "NEW",
        structureCode: "NEW_OROMIA",
        name: "New Oromia Administrative Structure",
        version: "2026.1",
        sourceChecksum: null,
        totalUnits: 0,
        zonesCount: 0,
        administrationsCount: 0,
        mappedUnitsCount: 0,
        unmappedUnitsCount: 0
      }
    };
  }
  const params = [newStruct.id];
  let idx = 2;
  let where = `asu.structure_id = $1 AND asu.is_active = 1`;
  if (zoneTownCity) {
    where += ` AND asu.zone_town_city = $${idx++}`;
    params.push(zoneTownCity);
  }
  if (administration) {
    where += ` AND asu.administration = $${idx++}`;
    params.push(administration);
  }
  if (newUnitId) {
    where += ` AND asu.id = $${idx++}`;
    params.push(newUnitId);
  }
  let scopeSql = "1 = 1";
  let scopeParams = [];
  if (!isNationalOrSuper(user)) {
    const scope = buildWoredaScopeFilter(user, idx, "m.old_woreda_id", "ow.zone_id", "oz.region_id");
    scopeSql = `(m.mapping_status = 'CONFIRMED' AND ${scope.sql})`;
    scopeParams = scope.params;
  }
  const units = await db.query(
    `SELECT asu.id, asu.zone_town_city, asu.administration, asu.administration_full_name, asu.woreda_name,
            COALESCE(m.mapping_status, 'UNMAPPED') AS mapping_status, m.old_woreda_id
     FROM administrative_structure_units asu
     LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = asu.id
     LEFT JOIN woredas ow ON ow.id = m.old_woreda_id
     LEFT JOIN zones oz ON oz.id = ow.zone_id
     WHERE ${where} AND ${scopeSql}
     ORDER BY COALESCE(asu.display_order, 9999), asu.zone_town_city, asu.administration, asu.woreda_name`,
    [...params, ...scopeParams]
  );
  const mappedIds = Array.from(
    new Set(
      units.filter((u) => u.mapping_status === "CONFIRMED" && u.old_woreda_id != null).map((u) => Number(u.old_woreda_id))
    )
  );
  const mappedUnitsCount = units.filter((u) => u.mapping_status === "CONFIRMED" && u.old_woreda_id != null).length;
  return {
    isNew: true,
    allowedOldWoredaIds: mappedIds,
    units,
    structureMeta: {
      code: "NEW",
      structureCode: "NEW_OROMIA",
      name: "New Oromia Administrative Structure",
      version: newStruct.version || "2026.1",
      sourceChecksum: newStruct.source_checksum || null,
      totalUnits: units.length,
      zonesCount: new Set(units.map((u) => u.zone_town_city)).size,
      administrationsCount: new Set(units.map((u) => u.administration)).size,
      mappedUnitsCount,
      unmappedUnitsCount: units.length - mappedUnitsCount
    }
  };
}
async function getCampaignMeta(db, campaignId) {
  const campaign = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [campaignId]);
  const days = await db.query(
    `SELECT id, day_number, day_label, campaign_date, day_type, is_locked
     FROM campaign_days WHERE campaign_id = $1 ORDER BY day_number`,
    [campaignId]
  );
  const latestReportedDay = await db.queryOne(
    `SELECT dr.campaign_day_id
     FROM daily_reports dr
     JOIN campaign_days cd ON cd.id = dr.campaign_day_id
     WHERE dr.campaign_id = $1
     ORDER BY cd.day_number DESC LIMIT 1`,
    [campaignId]
  );
  const todayIso = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const matchingToday = days.find((d) => d.campaign_date === todayIso);
  const latestByReport = days.find((d) => d.id === latestReportedDay?.campaign_day_id);
  const currentDay = matchingToday || latestByReport || days[0] || null;
  const elapsedDays = days.filter(
    (d) => currentDay ? d.day_number <= currentDay.day_number : d.campaign_date <= todayIso
  );
  return { campaign, days, currentDay, elapsedDaysCount: Math.max(1, elapsedDays.length || days.length || 1) };
}
function registerCommandCenterRoutes(router, db) {
  router.get("/dashboard", async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;
    const newUnitId = req.query.newUnitId ? Number(req.query.newUnitId) : null;
    const structureCtx = await resolveStructureSelection(
      db,
      user,
      req.query.structure,
      zoneTownCity,
      administration,
      newUnitId
    );
    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(
      user,
      2,
      structureCtx.isNew ? null : regionId,
      structureCtx.isNew ? null : zoneId,
      structureCtx.isNew ? null : woredaId,
      structureCtx.allowedOldWoredaIds
    );
    const shiftedFilter = buildGeoFilterClause(
      user,
      3,
      structureCtx.isNew ? null : regionId,
      structureCtx.isNew ? null : zoneId,
      structureCtx.isNew ? null : woredaId,
      structureCtx.allowedOldWoredaIds
    );
    const geoTotals = await db.queryOne(
      `SELECT COUNT(DISTINCT w.id) AS total_woredas,
              COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       WHERE w.is_active = 1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const dayParamClause = campaignDayId ? ` AND dr.campaign_day_id = $${filter.nextIndex}` : "";
    const dayParams = campaignDayId ? [...filter.params, campaignDayId] : filter.params;
    const vaccTotals = await db.queryOne(
      `SELECT COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned_reports,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(CAST(dr.submitted_at AS TEXT), 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS a0_11_vb,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS a0_11_nvb,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS a12_59_vb,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS a12_59_nvb,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS a60_120_vb,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS a60_120_nvb
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}${dayParamClause}`,
      [campaignId, ...dayParams]
    );
    const targetDayForDaily = campaignDayId || meta.currentDay?.id || null;
    let dailySummary = { vaccinated_0_59m: 0, vaccinated_60_120m: 0, reports_count: 0 };
    if (targetDayForDaily) {
      const dRowSafe = await db.queryOne(
        `SELECT COUNT(DISTINCT dr.id) AS cnt,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
         FROM daily_reports dr
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND dr.campaign_day_id = $2 AND ${shiftedFilter.sql}`,
        [campaignId, targetDayForDaily, ...shiftedFilter.params]
      );
      dailySummary = {
        vaccinated_0_59m: Number(dRowSafe?.v059 || 0),
        vaccinated_60_120m: Number(dRowSafe?.v60 || 0),
        reports_count: Number(dRowSafe?.cnt || 0)
      };
    }
    const vaccineRows = await db.query(
      `SELECT vi.vaccine_type,
              COALESCE(SUM(vi.vials_opening), 0) AS vials_opening,
              COALESCE(SUM(vi.vials_received), 0) AS vials_received,
              COALESCE(SUM(vi.vials_distributed), 0) AS vials_distributed,
              COALESCE(SUM(vi.vials_used), 0) AS vials_used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS vials_partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS vials_returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS vials_broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS vials_damaged_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS vials_lost,
              COALESCE(SUM(vi.vials_closing), 0) AS vials_closing,
              AVG(vi.computed_wastage_rate_pct) AS avg_wastage_pct,
              SUM(CASE WHEN vi.discrepancy_flag = 1 THEN 1 ELSE 0 END) AS discrepancy_count,
              SUM(CASE WHEN COALESCE(vi.computed_wastage_rate_pct, 0) > $2 THEN 1 ELSE 0 END) AS high_wastage_count
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${shiftedFilter.sql}
       GROUP BY vi.vaccine_type`,
      [
        campaignId,
        Number(meta.campaign?.wastage_alert_threshold_pct ?? 15),
        ...shiftedFilter.params
      ]
    );
    const zeroDoseTotals = await db.queryOne(
      `SELECT COALESCE(SUM(zd.identified_count), 0) AS identified,
              COALESCE(SUM(zd.linked_count), 0) AS linked,
              COALESCE(SUM(zd.vaccinated_count), 0) AS vaccinated
       FROM zero_dose_records zd
       JOIN woredas w ON w.id = zd.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE zd.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const underVaccTotals = await db.queryOne(
      `SELECT COALESCE(SUM(uv.identified_count), 0) AS identified,
              COALESCE(SUM(uv.linked_count), 0) AS linked,
              COALESCE(SUM(uv.vaccinated_count), 0) AS vaccinated
       FROM under_vaccinated_records uv
       JOIN woredas w ON w.id = uv.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE uv.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const teamsTotals = await db.queryOne(
      `SELECT COALESCE(SUM(vt.teams_deployed), 0) AS deployed,
              COALESCE(SUM(vt.teams_expected_to_report), 0) AS expected_to_report,
              COALESCE(SUM(vt.teams_reported), 0) AS reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE vt.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const socMobTotals = await db.queryOne(
      `SELECT COALESCE(SUM(sm.households_visited), 0) AS hh,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS groups,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS ipc
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sm.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const securitySummary = await db.query(
      `SELECT saa.accessibility_status, COUNT(*) AS count, COALESCE(SUM(saa.unreached_population), 0) AS unreached_population
       FROM security_affected_areas saa
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${filter.sql}
       GROUP BY saa.accessibility_status`,
      [campaignId, ...filter.params]
    );
    const surveillanceSummary = await db.query(
      `SELECT sa.alert_type, COALESCE(SUM(sa.alert_count), 0) AS total_alerts,
              SUM(CASE WHEN sa.status IN ('OPEN','UNDER_INVESTIGATION') THEN 1 ELSE 0 END) AS open_records
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${filter.sql}
       GROUP BY sa.alert_type`,
      [campaignId, ...filter.params]
    );
    const dailyTrendRaw = await db.query(
      `SELECT cd.id AS campaign_day_id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              COALESCE(SUM(
                vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
              ), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );
    const totalPlannedTarget = Number(geoTotals?.total_planned_target || 0);
    const divisorDays = Math.max(1, Number(meta.campaign?.target_divisor_days || 4));
    const dailyTarget = Number((totalPlannedTarget / divisorDays).toFixed(0));
    let running059 = 0;
    const dailyTrend = dailyTrendRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      running059 += v059;
      return {
        ...d,
        vaccinated_0_59m: v059,
        vaccinated_60_120m: Number(d.vaccinated_60_120m || 0),
        reports_submitted: Number(d.reports_submitted || 0),
        approved_reports: Number(d.approved_reports || 0),
        cumulative_0_59m: running059,
        daily_target: dailyTarget,
        daily_coverage_pct: dailyTarget > 0 ? Number((v059 / dailyTarget * 100).toFixed(1)) : 0,
        cumulative_coverage_pct: totalPlannedTarget > 0 ? Number((running059 / totalPlannedTarget * 100).toFixed(1)) : 0
      };
    });
    let zonePerformance = [];
    let newStructurePerformance = [];
    if (!structureCtx.isNew) {
      const rawZones = await db.query(
        `SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
                COALESCE(SUM(ct.total_planned_target), 0) AS planned_target,
                COUNT(DISTINCT dr.id) AS reports_submitted,
                SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
                COALESCE(SUM(
                  vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                  vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
                ), 0) AS vaccinated_0_59m,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
         FROM zones z
         JOIN woredas w ON w.zone_id = z.id
         LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
         LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE w.is_active = 1 AND ${filter.sql}
         GROUP BY z.id, z.name
         ORDER BY z.name`,
        [campaignId, ...filter.params]
      );
      zonePerformance = rawZones.map((zr) => ({
        zone_id: Number(zr.zone_id),
        zone_name: String(zr.zone_name),
        woredas_count: Number(zr.woredas_count || 0),
        planned_target: Number(zr.planned_target || 0),
        reports_submitted: Number(zr.reports_submitted || 0),
        approved_reports: Number(zr.approved_reports || 0),
        vaccinated_0_59m: Number(zr.vaccinated_0_59m || 0),
        vaccinated_60_120m: Number(zr.vaccinated_60_120m || 0)
      }));
    } else {
      const adminGroups = /* @__PURE__ */ new Map();
      for (const u of structureCtx.units) {
        const key = `${u.zone_town_city}|||${u.administration}`;
        let g = adminGroups.get(key);
        if (!g) {
          g = {
            zoneTownCity: u.zone_town_city,
            administration: u.administration,
            administrationFullName: u.administration_full_name,
            totalUnits: 0,
            mappedWoredaIds: /* @__PURE__ */ new Set(),
            unmappedCount: 0
          };
          adminGroups.set(key, g);
        }
        g.totalUnits++;
        if (u.mapping_status === "CONFIRMED" && u.old_woreda_id != null) {
          g.mappedWoredaIds.add(Number(u.old_woreda_id));
        } else {
          g.unmappedCount++;
        }
      }
      const woredaStatsMap = /* @__PURE__ */ new Map();
      if (structureCtx.allowedOldWoredaIds && structureCtx.allowedOldWoredaIds.length > 0) {
        const ph = structureCtx.allowedOldWoredaIds.map((_, i) => `$${i + 2}`).join(", ");
        const wTargetRows = await db.query(
          `SELECT ct.woreda_id, COALESCE(SUM(ct.total_planned_target), 0) AS planned
           FROM campaign_targets ct
           WHERE ct.campaign_id = $1 AND ct.settlement_id IS NULL AND ct.woreda_id IN (${ph})
           GROUP BY ct.woreda_id`,
          [campaignId, ...structureCtx.allowedOldWoredaIds]
        );
        for (const r of wTargetRows) {
          woredaStatsMap.set(Number(r.woreda_id), {
            planned: Number(r.planned || 0),
            reports: 0,
            approved: 0,
            v059: 0,
            v60: 0
          });
        }
        const wRepRows = await db.query(
          `SELECT dr.woreda_id,
                  COUNT(DISTINCT dr.id) AS reports,
                  SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
                  COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
                  COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
           FROM daily_reports dr
           LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
           WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND dr.woreda_id IN (${ph})
           GROUP BY dr.woreda_id`,
          [campaignId, ...structureCtx.allowedOldWoredaIds]
        );
        for (const r of wRepRows) {
          const cur = woredaStatsMap.get(Number(r.woreda_id)) ?? {
            planned: 0,
            reports: 0,
            approved: 0,
            v059: 0,
            v60: 0
          };
          cur.reports = Number(r.reports || 0);
          cur.approved = Number(r.approved || 0);
          cur.v059 = Number(r.v059 || 0);
          cur.v60 = Number(r.v60 || 0);
          woredaStatsMap.set(Number(r.woreda_id), cur);
        }
      }
      let idxCounter = 1;
      for (const g of adminGroups.values()) {
        let planned = 0;
        let reports = 0;
        let approved = 0;
        let v059 = 0;
        let v60 = 0;
        for (const wid of g.mappedWoredaIds) {
          const st = woredaStatsMap.get(wid);
          if (st) {
            planned += st.planned;
            reports += st.reports;
            approved += st.approved;
            v059 += st.v059;
            v60 += st.v60;
          }
        }
        const row = {
          zone_id: idxCounter++,
          zone_name: g.administrationFullName,
          zone_town_city: g.zoneTownCity,
          administration: g.administration,
          administration_full_name: g.administrationFullName,
          woredas_count: g.totalUnits,
          mapped_woredas_count: g.mappedWoredaIds.size,
          unmapped_woredas_count: g.unmappedCount,
          planned_target: planned,
          reports_submitted: reports,
          approved_reports: approved,
          vaccinated_0_59m: v059,
          vaccinated_60_120m: v60
        };
        newStructurePerformance.push(row);
        zonePerformance.push(row);
      }
    }
    const a0_11_vb = Number(vaccTotals?.a0_11_vb || 0);
    const a0_11_nvb = Number(vaccTotals?.a0_11_nvb || 0);
    const a12_59_vb = Number(vaccTotals?.a12_59_vb || 0);
    const a12_59_nvb = Number(vaccTotals?.a12_59_nvb || 0);
    const a60_120_vb = Number(vaccTotals?.a60_120_vb || 0);
    const a60_120_nvb = Number(vaccTotals?.a60_120_nvb || 0);
    const total059 = a0_11_vb + a0_11_nvb + a12_59_vb + a12_59_nvb;
    const total60120 = a60_120_vb + a60_120_nvb;
    const totalWoredas = structureCtx.isNew ? structureCtx.structureMeta.totalUnits : Number(geoTotals?.total_woredas || 0);
    const expectedReports = (structureCtx.isNew ? structureCtx.structureMeta.mappedUnitsCount : totalWoredas) * (campaignDayId ? 1 : meta.elapsedDaysCount);
    const totalReports = Number(vaccTotals?.total_reports || 0);
    const approvedReports = Number(vaccTotals?.approved_reports || 0);
    const pendingReviewReports = Number(vaccTotals?.pending_reports || 0);
    const returnedReports = Number(vaccTotals?.returned_reports || 0);
    const draftReports = Number(vaccTotals?.draft_reports || 0);
    const lateReports = Number(vaccTotals?.late_reports || 0);
    const submittedOrApproved = totalReports - draftReports;
    const missingReports = Math.max(0, expectedReports - submittedOrApproved);
    const mapVaccineRow = (vType) => {
      const row = vaccineRows.find((r) => r.vaccine_type === vType);
      return {
        vaccineType: vType,
        vialsOpening: Number(row?.vials_opening || 0),
        vialsReceived: Number(row?.vials_received || 0),
        vialsDistributed: Number(row?.vials_distributed || 0),
        vialsUsed: Number(row?.vials_used || 0),
        vialsPartiallyUsed: Number(row?.vials_partially_used || 0),
        vialsReturnedGood: Number(row?.vials_returned_good || 0),
        vialsBroken: Number(row?.vials_broken || 0),
        vialsDamagedVvm: Number(row?.vials_damaged_vvm || 0),
        vialsLost: Number(row?.vials_lost || 0),
        vialsClosing: Number(row?.vials_closing || 0),
        avgWastagePct: row?.avg_wastage_pct != null ? Number(Number(row.avg_wastage_pct).toFixed(2)) : 0,
        discrepancyCount: Number(row?.discrepancy_count || 0),
        highWastageCount: Number(row?.high_wastage_count || 0)
      };
    };
    const securityMap = {};
    let secTotalSettlements = 0;
    let secUnreachedPop = 0;
    for (const s of securitySummary) {
      const cnt = Number(s.count || 0);
      secTotalSettlements += cnt;
      secUnreachedPop += Number(s.unreached_population || 0);
      securityMap[String(s.accessibility_status)] = cnt;
    }
    const afpRow = surveillanceSummary.find((s) => s.alert_type === "AFP");
    const aefiRow = surveillanceSummary.find((s) => s.alert_type === "AEFI");
    res.json({
      structureMeta: structureCtx.structureMeta,
      campaignMeta: {
        currentDayNumber: meta.currentDay?.day_number || 1,
        currentDayLabel: meta.currentDay?.day_label || "Day 1",
        currentReportingDate: meta.currentDay?.campaign_date || meta.campaign?.start_date || "",
        elapsedDaysCount: meta.elapsedDaysCount
      },
      kpis: {
        totalWoredas,
        totalPlannedTarget,
        dailyTarget,
        totalReports,
        approvedReports,
        pendingReviewReports,
        returnedReports,
        draftReports,
        lateReports,
        expectedReports,
        missingReports,
        completenessPct: expectedReports > 0 ? Number((submittedOrApproved / expectedReports * 100).toFixed(1)) : 0,
        approvalPct: expectedReports > 0 ? Number((approvedReports / expectedReports * 100).toFixed(1)) : 0,
        totalVaccinated0_59m: total059,
        totalVaccinated60_120m: total60120,
        overallCoveragePct: totalPlannedTarget > 0 ? Number((total059 / totalPlannedTarget * 100).toFixed(1)) : 0,
        dailyVaccinated0_59m: dailySummary.vaccinated_0_59m,
        dailyVaccinated60_120m: dailySummary.vaccinated_60_120m,
        dailyCoveragePct: dailyTarget > 0 ? Number((dailySummary.vaccinated_0_59m / dailyTarget * 100).toFixed(1)) : 0,
        ageGroups: {
          age0_11m: { vaccinatedBefore: a0_11_vb, notVaccinatedBefore: a0_11_nvb, total: a0_11_vb + a0_11_nvb },
          age12_59m: { vaccinatedBefore: a12_59_vb, notVaccinatedBefore: a12_59_nvb, total: a12_59_vb + a12_59_nvb },
          age60_120m: { vaccinatedBefore: a60_120_vb, notVaccinatedBefore: a60_120_nvb, total: total60120 },
          vaccinatedBeforeTotal: a0_11_vb + a12_59_vb + a60_120_vb,
          notVaccinatedBeforeTotal: a0_11_nvb + a12_59_nvb + a60_120_nvb
        },
        vaccines: {
          nopv2: mapVaccineRow("nOPV2"),
          bopv: mapVaccineRow("bOPV")
        },
        surveillance: {
          afpTotal: Number(afpRow?.total_alerts || 0),
          afpOpen: Number(afpRow?.open_records || 0),
          aefiTotal: Number(aefiRow?.total_alerts || 0),
          aefiOpen: Number(aefiRow?.open_records || 0)
        },
        zeroDose: {
          identified: Number(zeroDoseTotals?.identified || 0),
          linked: Number(zeroDoseTotals?.linked || 0),
          vaccinated: Number(zeroDoseTotals?.vaccinated || 0)
        },
        underVaccinated: {
          identified: Number(underVaccTotals?.identified || 0),
          linked: Number(underVaccTotals?.linked || 0),
          vaccinated: Number(underVaccTotals?.vaccinated || 0)
        },
        teams: {
          deployed: Number(teamsTotals?.deployed || 0),
          expectedToReport: Number(teamsTotals?.expected_to_report || 0),
          reported: Number(teamsTotals?.reported || 0),
          missingReports: Math.max(0, Number(teamsTotals?.expected_to_report || 0) - Number(teamsTotals?.reported || 0))
        },
        socialMobilization: {
          householdsVisited: Number(socMobTotals?.hh || 0),
          groupDiscussions: Number(socMobTotals?.groups || 0),
          homeIpc: Number(socMobTotals?.ipc || 0)
        },
        security: {
          totalSettlements: secTotalSettlements,
          accessible: securityMap.ACCESSIBLE || 0,
          partiallyAccessible: securityMap.PARTIALLY_ACCESSIBLE || 0,
          inaccessible: securityMap.INACCESSIBLE || 0,
          accessRestored: securityMap.ACCESS_RESTORED || 0,
          underAssessment: securityMap.UNDER_ASSESSMENT || 0,
          unreachedPopulation: secUnreachedPop
        }
      },
      dailyTrend,
      securitySummary,
      surveillanceSummary,
      zonePerformance,
      newStructurePerformance
    });
  });
  router.get("/analytics", async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);
    const regionalRows = await db.query(
      `SELECT r.id AS region_id, r.name AS region_name,
              COUNT(DISTINCT z.id) AS zones_count,
              COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target)
                FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                JOIN zones z2 ON z2.id = w2.zone_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND z2.region_id = r.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM regions r
       JOIN zones z ON z.region_id = r.id
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY r.id, r.name
       ORDER BY r.name`,
      [campaignId, ...filter.params]
    );
    const zoneRows = await db.query(
      `SELECT z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target)
                FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM zones z
       JOIN regions r ON r.id = z.region_id
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY z.id, z.name, r.name
       ORDER BY z.name`,
      [campaignId, ...filter.params]
    );
    const woredaRows = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.id, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...filter.params]
    );
    const elapsed = meta.elapsedDaysCount;
    const enrichZone = zoneRows.map((z) => {
      const target = Number(z.planned_target || 0);
      const vacc = Number(z.vaccinated_0_59m || 0);
      const appVacc = Number(z.approved_vaccinated_0_59m || 0);
      const wCount = Number(z.woredas_count || 0);
      const expected = wCount * elapsed;
      const submitted = Number(z.reports_submitted || 0);
      const approved = Number(z.approved_reports || 0);
      const unapproved = Number(z.unapproved_reports || 0);
      const completenessPct = expected > 0 ? Number((submitted / expected * 100).toFixed(1)) : 0;
      const warnings = [];
      if (target <= 0) warnings.push("Missing campaign target");
      if (unapproved > 0) warnings.push(`${unapproved} unapproved report(s)`);
      if (submitted < expected) warnings.push(`${expected - submitted} missing report(s)`);
      return {
        zone_id: Number(z.zone_id),
        zone_name: String(z.zone_name),
        region_name: String(z.region_name),
        woredas_count: wCount,
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(z.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number((appVacc / target * 100).toFixed(1)) : 0,
        expected_reports: expected,
        reports_submitted: submitted,
        approved_reports: approved,
        unapproved_reports: unapproved,
        completeness_pct: completenessPct,
        ranking_reliable: target > 0 && unapproved === 0 && submitted >= expected,
        warning_reason: warnings.join("; ")
      };
    });
    const zoneRankings = [...enrichZone].sort((a, b) => b.approved_coverage_pct - a.approved_coverage_pct || b.coverage_pct - a.coverage_pct).map((z, idx) => ({ rank: idx + 1, ...z }));
    const enrichWoredas = woredaRows.map((w) => {
      const target = Number(w.planned_target || 0);
      const vacc = Number(w.vaccinated_0_59m || 0);
      const appVacc = Number(w.approved_vaccinated_0_59m || 0);
      const submitted = Number(w.reports_submitted || 0);
      const approved = Number(w.approved_reports || 0);
      const unapproved = Number(w.unapproved_reports || 0);
      const warnings = [];
      if (target <= 0) warnings.push("Missing target");
      if (unapproved > 0) warnings.push(`${unapproved} unapproved`);
      if (submitted < elapsed) warnings.push(`${elapsed - submitted} missing day(s)`);
      return {
        woreda_id: Number(w.woreda_id),
        woreda_name: String(w.woreda_name),
        zone_id: Number(w.zone_id),
        zone_name: String(w.zone_name),
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(w.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number((appVacc / target * 100).toFixed(1)) : 0,
        expected_reports: elapsed,
        reports_submitted: submitted,
        approved_reports: approved,
        unapproved_reports: unapproved,
        ranking_reliable: target > 0 && unapproved === 0 && submitted >= elapsed,
        warning_reason: warnings.join("; ")
      };
    });
    const woredaRankings = [...enrichWoredas].sort((a, b) => b.approved_coverage_pct - a.approved_coverage_pct || b.coverage_pct - a.coverage_pct).map((w, idx) => ({ rank: idx + 1, ...w }));
    const underperformingAreas = enrichWoredas.filter((w) => w.planned_target > 0 && w.coverage_pct < 80 || w.reports_submitted < elapsed).sort((a, b) => a.coverage_pct - b.coverage_pct).slice(0, 60);
    const ageDist = await db.queryOne(
      `SELECT COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS a0_11_vb,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS a0_11_nvb,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS a12_59_vb,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS a12_59_nvb,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS a60_120_vb,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS a60_120_nvb
       FROM daily_reports dr
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const dailyTrendsRaw = await db.query(
      `SELECT cd.id AS campaign_day_id, cd.day_number, cd.day_label, cd.campaign_date,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.id, cd.day_number, cd.day_label, cd.campaign_date
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );
    let cumulative = 0;
    const totalTargetAll = enrichZone.reduce((s, z) => s + z.planned_target, 0);
    const dailyTrends = dailyTrendsRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      cumulative += v059;
      return {
        ...d,
        vaccinated_0_59m: v059,
        vaccinated_60_120m: Number(d.vaccinated_60_120m || 0),
        cumulative_0_59m: cumulative,
        cumulative_coverage_pct: totalTargetAll > 0 ? Number((cumulative / totalTargetAll * 100).toFixed(1)) : 0
      };
    });
    const unapprovedTotal = enrichWoredas.reduce((s, w) => s + w.unapproved_reports, 0);
    const missingTotal = enrichWoredas.filter((w) => w.reports_submitted < elapsed).length;
    const zeroTargetCount = enrichWoredas.filter((w) => w.planned_target <= 0).length;
    const regionalComparison = regionalRows.map((r) => {
      const target = Number(r.planned_target || 0);
      const vacc = Number(r.vaccinated_0_59m || 0);
      const appVacc = Number(r.approved_vaccinated_0_59m || 0);
      const wCnt = Number(r.woredas_count || 0);
      const expected = wCnt * elapsed;
      const submitted = Number(r.reports_submitted || 0);
      return {
        region_id: Number(r.region_id),
        region_name: String(r.region_name),
        zones_count: Number(r.zones_count || 0),
        woredas_count: wCnt,
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(r.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number((appVacc / target * 100).toFixed(1)) : 0,
        expected_reports: expected,
        reports_submitted: submitted,
        approved_reports: Number(r.approved_reports || 0),
        unapproved_reports: Number(r.unapproved_reports || 0),
        completeness_pct: expected > 0 ? Number((submitted / expected * 100).toFixed(1)) : 0
      };
    });
    res.json({
      dataQualityWarning: {
        hasUnapprovedOrIncompleteData: unapprovedTotal > 0 || missingTotal > 0 || zeroTargetCount > 0,
        unapprovedReportCount: unapprovedTotal,
        incompleteWoredasCount: missingTotal,
        zeroTargetWoredaCount: zeroTargetCount,
        message: unapprovedTotal > 0 || missingTotal > 0 || zeroTargetCount > 0 ? `Caution: Rankings include provisional data \u2014 ${unapprovedTotal} unapproved report(s), ${missingTotal} woreda(s) with incomplete days, and ${zeroTargetCount} woreda(s) without planned targets.` : "All reports and targets in scope are approved and complete."
      },
      regionalComparison,
      zoneRankings,
      woredaRankings,
      underperformingAreas,
      ageGroupDistribution: {
        age0_11m: Number(ageDist?.a0_11_vb || 0) + Number(ageDist?.a0_11_nvb || 0),
        age12_59m: Number(ageDist?.a12_59_vb || 0) + Number(ageDist?.a12_59_nvb || 0),
        age60_120m: Number(ageDist?.a60_120_vb || 0) + Number(ageDist?.a60_120_nvb || 0),
        vaccinatedBefore: Number(ageDist?.a0_11_vb || 0) + Number(ageDist?.a12_59_vb || 0) + Number(ageDist?.a60_120_vb || 0),
        notVaccinatedBefore: Number(ageDist?.a0_11_nvb || 0) + Number(ageDist?.a12_59_nvb || 0) + Number(ageDist?.a60_120_nvb || 0)
      },
      dailyTrends
    });
  });
  router.get("/command-room", async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);
    const elapsed = meta.elapsedDaysCount;
    const geoTotals = await db.queryOne(
      `SELECT COUNT(DISTINCT w.id) AS total_woredas,
              COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       WHERE w.is_active = 1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const vaccSummary = await db.queryOne(
      `SELECT COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned_reports,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(dr.submitted_at, 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS a0_11,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS a12_59,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS a60_120,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_12_59m_vaccinated_before), 0) AS vb_0_59,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS nvb_0_59
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const zoneOverview = await db.query(
      `SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY z.id, z.name
       ORDER BY z.name`,
      [campaignId, ...filter.params]
    );
    const rankedZones = zoneOverview.map((z) => {
      const target = Number(z.planned_target || 0);
      const vacc = Number(z.vaccinated_0_59m || 0);
      return {
        zone_id: Number(z.zone_id),
        zone_name: String(z.zone_name || ""),
        woredas_count: Number(z.woredas_count || 0),
        planned_target: target,
        vaccinated_0_59m: vacc,
        vaccinated_60_120m: Number(z.vaccinated_60_120m || 0),
        reports_submitted: Number(z.reports_submitted || 0),
        approved_reports: Number(z.approved_reports || 0),
        expected_reports: Number(z.woredas_count || 0) * elapsed,
        coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0
      };
    }).sort((a, b) => b.coverage_pct - a.coverage_pct);
    const dailySeriesRaw = await db.query(
      `SELECT cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.day_number, cd.day_label, cd.campaign_date, cd.day_type
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );
    let cum059 = 0;
    const dailySeries = dailySeriesRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      cum059 += v059;
      return { ...d, vaccinated_0_59m: v059, vaccinated_60_120m: Number(d.vaccinated_60_120m || 0), cumulative_0_59m: cum059 };
    });
    const woredaPerf = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target`,
      [campaignId, ...filter.params]
    );
    const sortedWoredas = woredaPerf.map((w) => {
      const target = Number(w.planned_target || 0);
      const vacc = Number(w.vaccinated_0_59m || 0);
      return {
        ...w,
        planned_target: target,
        vaccinated_0_59m: vacc,
        coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0
      };
    }).sort((a, b) => b.coverage_pct - a.coverage_pct);
    const vaccineStocks = await db.query(
      `SELECT vi.vaccine_type,
              COALESCE(SUM(vi.vials_opening), 0) AS opening,
              COALESCE(SUM(vi.vials_received), 0) AS received,
              COALESCE(SUM(vi.vials_distributed), 0) AS distributed,
              COALESCE(SUM(vi.vials_used), 0) AS used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS damaged_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS lost,
              COALESCE(SUM(vi.vials_closing), 0) AS closing,
              AVG(vi.computed_wastage_rate_pct) AS avg_wastage_pct
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${filter.sql}
       GROUP BY vi.vaccine_type`,
      [campaignId, ...filter.params]
    );
    const vaccineAlerts = await db.query(
      `SELECT z.name AS zone_name, w.name AS woreda_name, cd.day_label, vi.vaccine_type,
              vi.computed_wastage_rate_pct, vi.vials_lost, vi.vials_broken, vi.discrepancy_flag, vi.discrepancy_note
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${filter.sql}
         AND (vi.discrepancy_flag = 1 OR COALESCE(vi.computed_wastage_rate_pct, 0) > ${Number(meta.campaign?.wastage_alert_threshold_pct ?? 15)} OR vi.vials_lost > 0)
       ORDER BY vi.discrepancy_flag DESC, COALESCE(vi.computed_wastage_rate_pct, 0) DESC
       LIMIT 15`,
      [campaignId, ...filter.params]
    );
    const survAlerts = await db.query(
      `SELECT sa.id, sa.alert_type, sa.alert_count, sa.reporting_date, sa.status, sa.responsible_officer_name,
              w.name AS woreda_name, z.name AS zone_name
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${filter.sql}
       ORDER BY CASE WHEN sa.status = 'OPEN' THEN 0 ELSE 1 END, sa.reporting_date DESC
       LIMIT 20`,
      [campaignId, ...filter.params]
    );
    const secBreakdown = await db.query(
      `SELECT saa.accessibility_status, COUNT(*) AS settlements_count, COALESCE(SUM(saa.unreached_population), 0) AS unreached_population
       FROM security_affected_areas saa
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${filter.sql}
       GROUP BY saa.accessibility_status`,
      [campaignId, ...filter.params]
    );
    const inaccessibleAreas = await db.query(
      `SELECT saa.id, s.name AS settlement_name, w.name AS woreda_name, z.name AS zone_name,
              saa.accessibility_status, saa.unreached_population, saa.operational_remarks
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND saa.accessibility_status IN ('INACCESSIBLE','PARTIALLY_ACCESSIBLE') AND ${filter.sql}
       ORDER BY saa.unreached_population DESC, z.name, w.name
       LIMIT 15`,
      [campaignId, ...filter.params]
    );
    const teamsTotals = await db.queryOne(
      `SELECT COALESCE(SUM(vt.teams_deployed), 0) AS deployed,
              COALESCE(SUM(vt.teams_expected_to_report), 0) AS expected,
              COALESCE(SUM(vt.teams_reported), 0) AS reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE vt.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );
    const totalPlannedTarget = Number(geoTotals?.total_planned_target || 0);
    const totalWoredas = Number(geoTotals?.total_woredas || 0);
    const total059 = Number(vaccSummary?.a0_11 || 0) + Number(vaccSummary?.a12_59 || 0);
    const total60120 = Number(vaccSummary?.a60_120 || 0);
    const expectedReports = totalWoredas * elapsed;
    const totalReports = Number(vaccSummary?.total_reports || 0);
    const approvedReports = Number(vaccSummary?.approved_reports || 0);
    const pendingReports = Number(vaccSummary?.pending_reports || 0);
    const returnedReports = Number(vaccSummary?.returned_reports || 0);
    const draftReports = Number(vaccSummary?.draft_reports || 0);
    const lateReports = Number(vaccSummary?.late_reports || 0);
    const submittedTotal = totalReports - draftReports;
    const missingReports = Math.max(0, expectedReports - submittedTotal);
    const warnings = [];
    if (totalPlannedTarget <= 0) warnings.push("Campaign planned targets are not populated for all woredas in scope.");
    if (approvedReports < submittedTotal) warnings.push(`${submittedTotal - approvedReports} submitted report(s) are still awaiting approval.`);
    if (missingReports > 0) warnings.push(`${missingReports} expected woreda daily report(s) have not been submitted.`);
    if (vaccineAlerts.length > 0) warnings.push(`${vaccineAlerts.length} vaccine accountability or high-wastage alert(s) detected.`);
    res.json({
      meta: {
        campaignName: meta.campaign?.name || "OHB Polio SIA Campaign",
        campaignCode: meta.campaign?.code || "",
        currentReportingDate: meta.currentDay?.campaign_date || meta.campaign?.start_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
        currentCampaignDayNumber: meta.currentDay?.day_number || 1,
        currentCampaignDayLabel: meta.currentDay?.day_label || "Day 1",
        currentDayType: meta.currentDay?.day_type || "REGULAR",
        generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        warnings
      },
      screen1RegionalOverview: {
        totalWoredas,
        totalPlannedTarget,
        totalVaccinated0_59m: total059,
        totalVaccinated60_120m: total60120,
        coveragePct: totalPlannedTarget > 0 ? Number((total059 / totalPlannedTarget * 100).toFixed(1)) : 0,
        zoneRankings: rankedZones
      },
      screen2VaccinationPerformance: {
        dailySeries,
        ageGroups: {
          age0_11m: Number(vaccSummary?.a0_11 || 0),
          age12_59m: Number(vaccSummary?.a12_59 || 0),
          age60_120m: total60120,
          vaccinatedBefore0_59m: Number(vaccSummary?.vb_0_59 || 0),
          notVaccinatedBefore0_59m: Number(vaccSummary?.nvb_0_59 || 0)
        },
        topWoredas: sortedWoredas.slice(0, 8),
        bottomWoredas: [...sortedWoredas].reverse().slice(0, 8)
      },
      screen3VaccineManagement: {
        stocks: vaccineStocks,
        accountabilityAlerts: vaccineAlerts,
        wastageThresholdPct: Number(meta.campaign?.wastage_alert_threshold_pct ?? 15)
      },
      screen4SurveillanceAndSecurity: {
        surveillanceAlerts: survAlerts,
        securityBreakdown: secBreakdown,
        inaccessibleAreas
      },
      screen5ReportingCompliance: {
        expectedReports,
        submittedReports: submittedTotal,
        approvedReports,
        pendingReports,
        returnedReports,
        draftReports,
        lateReports,
        missingReports,
        completenessPct: expectedReports > 0 ? Number((submittedTotal / expectedReports * 100).toFixed(1)) : 0,
        approvalPct: expectedReports > 0 ? Number((approvedReports / expectedReports * 100).toFixed(1)) : 0,
        teamsCompliance: {
          deployed: Number(teamsTotals?.deployed || 0),
          expected: Number(teamsTotals?.expected || 0),
          reported: Number(teamsTotals?.reported || 0),
          missing: Math.max(0, Number(teamsTotals?.expected || 0) - Number(teamsTotals?.reported || 0))
        },
        zoneCompliance: rankedZones.map((z) => ({
          zone_id: z.zone_id,
          zone_name: z.zone_name,
          expected_reports: z.expected_reports,
          reports_submitted: z.reports_submitted,
          approved_reports: z.approved_reports,
          missing_reports: Math.max(0, z.expected_reports - z.reports_submitted),
          completeness_pct: z.expected_reports > 0 ? Number((z.reports_submitted / z.expected_reports * 100).toFixed(1)) : 0
        }))
      }
    });
  });
  async function runEarlyWarningScan(campaignId) {
    const meta = await getCampaignMeta(db, campaignId);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const wastageLimit = Number(meta.campaign?.wastage_alert_threshold_pct ?? 15);
    const divisor = Math.max(1, Number(meta.campaign?.target_divisor_days || 4));
    const detected = [];
    const activeDayIds = await db.query(
      `SELECT DISTINCT cd.id, cd.day_label, cd.campaign_date
       FROM campaign_days cd
       JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1
       ORDER BY cd.day_number`,
      [campaignId]
    );
    const daysToEvaluate = activeDayIds.length > 0 ? activeDayIds : meta.currentDay ? [meta.currentDay] : [];
    for (const day of daysToEvaluate) {
      const missingWoredas = await db.query(
        `SELECT w.id, w.name, z.name AS zone_name
         FROM woredas w
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.campaign_day_id = $2 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
         WHERE w.is_active = 1 AND dr.id IS NULL
         LIMIT 80`,
        [campaignId, day.id]
      );
      for (const mw of missingWoredas) {
        detected.push({
          campaignDayId: day.id,
          woredaId: mw.id,
          settlementId: null,
          alertCode: "MISSING_DAILY_REPORT",
          category: "REPORTING",
          severity: "HIGH",
          title: `Missing Daily Report: ${mw.name} (${day.day_label})`,
          description: `${mw.zone_name} / ${mw.name} has not submitted a daily administrative report for ${day.day_label} (${day.campaign_date}).`,
          metricValue: "0 submitted",
          thresholdValue: "1 expected",
          dedupKey: `c${campaignId}:d${day.id}:w${mw.id}:MISSING_DAILY_REPORT`
        });
      }
    }
    const lateRows = await db.query(
      `SELECT dr.id, dr.woreda_id, w.name AS woreda_name, dr.campaign_day_id, cd.day_label, cd.campaign_date, dr.submitted_at
       FROM daily_reports dr
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE dr.campaign_id = $1 AND dr.submitted_at IS NOT NULL AND substr(dr.submitted_at, 1, 10) > cd.campaign_date`,
      [campaignId]
    );
    for (const lr of lateRows) {
      detected.push({
        campaignDayId: lr.campaign_day_id,
        woredaId: lr.woreda_id,
        settlementId: null,
        alertCode: "LATE_SUBMISSION",
        category: "REPORTING",
        severity: "MEDIUM",
        title: `Late Report Submission: ${lr.woreda_name} (${lr.day_label})`,
        description: `Report #${lr.id} for ${lr.day_label} (${lr.campaign_date}) was submitted late on ${String(lr.submitted_at).slice(0, 10)}.`,
        metricValue: String(lr.submitted_at).slice(0, 10),
        thresholdValue: lr.campaign_date,
        dedupKey: `c${campaignId}:d${lr.campaign_day_id}:w${lr.woreda_id}:LATE_SUBMISSION`
      });
    }
    const covRows = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              ct.total_planned_target AS planned_target,
              COUNT(DISTINCT dr.id) AS days_reported,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vacc_0_59
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ct.total_planned_target > 0
       GROUP BY w.id, w.name, z.name, ct.total_planned_target`,
      [campaignId]
    );
    for (const cr of covRows) {
      const pct = Number(cr.vacc_0_59) / Number(cr.planned_target) * 100;
      const expectedByNowPct = Math.min(100, Number(cr.days_reported) / divisor * 100);
      if (pct < expectedByNowPct * 0.75 && Number(cr.days_reported) >= 1) {
        detected.push({
          campaignDayId: null,
          woredaId: cr.woreda_id,
          settlementId: null,
          alertCode: "LOW_COVERAGE",
          category: "COVERAGE",
          severity: pct < 50 ? "CRITICAL" : "HIGH",
          title: `Low Vaccination Coverage: ${cr.woreda_name}`,
          description: `${cr.zone_name} / ${cr.woreda_name} reached ${pct.toFixed(1)}% (${cr.vacc_0_59.toLocaleString()} / ${cr.planned_target.toLocaleString()}) across ${cr.days_reported} reported day(s).`,
          metricValue: `${pct.toFixed(1)}%`,
          thresholdValue: `${(expectedByNowPct * 0.75).toFixed(1)}%`,
          dedupKey: `c${campaignId}:w${cr.woreda_id}:LOW_COVERAGE`
        });
      }
      if (pct > 110) {
        detected.push({
          campaignDayId: null,
          woredaId: cr.woreda_id,
          settlementId: null,
          alertCode: "ABOVE_TARGET_VACCINATION",
          category: "COVERAGE",
          severity: "MEDIUM",
          title: `Vaccination Above Target: ${cr.woreda_name}`,
          description: `${cr.zone_name} / ${cr.woreda_name} reported ${pct.toFixed(1)}% coverage (${cr.vacc_0_59.toLocaleString()} vs target ${cr.planned_target.toLocaleString()}), exceeding 110% validation threshold.`,
          metricValue: `${pct.toFixed(1)}%`,
          thresholdValue: "110.0%",
          dedupKey: `c${campaignId}:w${cr.woreda_id}:ABOVE_TARGET_VACCINATION`
        });
      }
    }
    const vacIssues = await db.query(
      `SELECT dr.woreda_id, w.name AS woreda_name, dr.campaign_day_id, cd.day_label,
              vi.vaccine_type, vi.vials_lost, vi.vials_broken, vi.computed_wastage_rate_pct,
              vi.discrepancy_flag, vi.discrepancy_note
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE dr.campaign_id = $1
         AND (vi.vials_lost > 0 OR vi.vials_broken > 2 OR COALESCE(vi.computed_wastage_rate_pct, 0) > $2 OR vi.discrepancy_flag = 1)`,
      [campaignId, wastageLimit]
    );
    for (const vi of vacIssues) {
      if (Number(vi.vials_lost) > 0 || Number(vi.vials_broken) > 2) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: "UNEXPECTED_VACCINE_LOSS",
          category: "VACCINE",
          severity: Number(vi.vials_lost) > 0 ? "CRITICAL" : "HIGH",
          title: `Unexpected ${vi.vaccine_type} Loss/Breakage: ${vi.woreda_name}`,
          description: `${vi.woreda_name} (${vi.day_label}) reported ${vi.vials_lost} lost and ${vi.vials_broken} broken ${vi.vaccine_type} vials.`,
          metricValue: `${vi.vials_lost} lost, ${vi.vials_broken} broken`,
          thresholdValue: "0 lost",
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:UNEXPECTED_VACCINE_LOSS`
        });
      }
      if (vi.computed_wastage_rate_pct != null && Number(vi.computed_wastage_rate_pct) > wastageLimit) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: "HIGH_WASTAGE",
          category: "VACCINE",
          severity: Number(vi.computed_wastage_rate_pct) > wastageLimit * 1.5 ? "CRITICAL" : "HIGH",
          title: `High ${vi.vaccine_type} Wastage (${Number(vi.computed_wastage_rate_pct).toFixed(1)}%): ${vi.woreda_name}`,
          description: `${vi.woreda_name} (${vi.day_label}) wastage rate reached ${Number(vi.computed_wastage_rate_pct).toFixed(1)}%, above campaign threshold (${wastageLimit}%).`,
          metricValue: `${Number(vi.computed_wastage_rate_pct).toFixed(1)}%`,
          thresholdValue: `${wastageLimit}%`,
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:HIGH_WASTAGE`
        });
      }
      if (Number(vi.discrepancy_flag) === 1) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: "STOCK_DISCREPANCY",
          category: "VACCINE",
          severity: "CRITICAL",
          title: `${vi.vaccine_type} Stock Balance Discrepancy: ${vi.woreda_name}`,
          description: vi.discrepancy_note || `Stock accountability equation mismatch detected in ${vi.woreda_name} (${vi.day_label}).`,
          metricValue: "Discrepancy Flagged",
          thresholdValue: "0 discrepancy",
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:STOCK_DISCREPANCY`
        });
      }
    }
    const secIssues = await db.query(
      `SELECT saa.woreda_id, w.name AS woreda_name, saa.settlement_id, s.name AS settlement_name,
              saa.accessibility_status, saa.unreached_population,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vacc_count
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = saa.campaign_id AND dr.settlement_id = saa.settlement_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE saa.campaign_id = $1
         AND (saa.accessibility_status = 'INACCESSIBLE' OR saa.unreached_population > 0)
       GROUP BY saa.id, saa.woreda_id, w.name, saa.settlement_id, s.name, saa.accessibility_status, saa.unreached_population
       LIMIT 100`,
      [campaignId]
    );
    for (const si of secIssues) {
      if (si.accessibility_status === "INACCESSIBLE") {
        detected.push({
          campaignDayId: null,
          woredaId: si.woreda_id,
          settlementId: si.settlement_id,
          alertCode: "INACCESSIBLE_SETTLEMENT",
          category: "SECURITY",
          severity: "CRITICAL",
          title: `Inaccessible Settlement: ${si.settlement_name} (${si.woreda_name})`,
          description: `${si.settlement_name} is marked INACCESSIBLE with ${Number(si.unreached_population || 0).toLocaleString()} estimated unreached children.`,
          metricValue: `${Number(si.unreached_population || 0)} unreached`,
          thresholdValue: "Accessible",
          dedupKey: `c${campaignId}:s${si.settlement_id}:INACCESSIBLE_SETTLEMENT`
        });
      } else if (Number(si.vacc_count) === 0 && Number(si.unreached_population) > 0) {
        detected.push({
          campaignDayId: null,
          woredaId: si.woreda_id,
          settlementId: si.settlement_id,
          alertCode: "SECURITY_AREA_NO_PROGRESS",
          category: "SECURITY",
          severity: "HIGH",
          title: `No Vaccination Progress in Security Area: ${si.settlement_name}`,
          description: `Security-affected settlement ${si.settlement_name} (${si.woreda_name}) has 0 settlement vaccination records logged.`,
          metricValue: "0 vaccinated",
          thresholdValue: ">0 progress",
          dedupKey: `c${campaignId}:s${si.settlement_id}:SECURITY_AREA_NO_PROGRESS`
        });
      }
    }
    const teamIssues = await db.query(
      `SELECT vt.woreda_id, w.name AS woreda_name, vt.campaign_day_id, cd.day_label,
              vt.teams_expected_to_report, vt.teams_reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       WHERE vt.campaign_id = $1 AND vt.teams_expected_to_report > vt.teams_reported`,
      [campaignId]
    );
    for (const ti of teamIssues) {
      const diff = Number(ti.teams_expected_to_report) - Number(ti.teams_reported);
      detected.push({
        campaignDayId: ti.campaign_day_id,
        woredaId: ti.woreda_id,
        settlementId: null,
        alertCode: "MISSING_TEAM_REPORTS",
        category: "TEAMS",
        severity: diff >= 5 ? "HIGH" : "MEDIUM",
        title: `Missing Team Reports (${diff}): ${ti.woreda_name} (${ti.day_label})`,
        description: `${ti.teams_reported} of ${ti.teams_expected_to_report} expected vaccination teams reported in ${ti.woreda_name} on ${ti.day_label}.`,
        metricValue: `${ti.teams_reported}/${ti.teams_expected_to_report}`,
        thresholdValue: `${ti.teams_expected_to_report}/${ti.teams_expected_to_report}`,
        dedupKey: `c${campaignId}:d${ti.campaign_day_id}:w${ti.woreda_id}:MISSING_TEAM_REPORTS`
      });
    }
    const survIssues = await db.query(
      `SELECT sa.id, sa.woreda_id, w.name AS woreda_name, sa.campaign_day_id, sa.alert_type, sa.alert_count, sa.status, sa.reporting_date
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       WHERE sa.campaign_id = $1 AND sa.status IN ('OPEN','UNDER_INVESTIGATION') AND sa.alert_count > 0`,
      [campaignId]
    );
    for (const si of survIssues) {
      detected.push({
        campaignDayId: si.campaign_day_id,
        woredaId: si.woreda_id,
        settlementId: null,
        alertCode: "UNRESOLVED_SURVEILLANCE",
        category: "SURVEILLANCE",
        severity: si.alert_type === "AFP" ? "CRITICAL" : "HIGH",
        title: `Unresolved ${si.alert_type} Alert (${si.alert_count}): ${si.woreda_name}`,
        description: `${si.alert_count} ${si.alert_type} alert(s) reported on ${si.reporting_date} in ${si.woreda_name} remain ${si.status}.`,
        metricValue: `${si.alert_count} (${si.status})`,
        thresholdValue: "VERIFIED/CLOSED",
        dedupKey: `c${campaignId}:sa${si.id}:UNRESOLVED_SURVEILLANCE`
      });
    }
    let newlyInserted = 0;
    for (const a of detected) {
      const existing = await db.queryOne(
        `SELECT id, status FROM operational_alerts WHERE dedup_key = $1`,
        [a.dedupKey]
      );
      if (!existing) {
        const alertId = await db.insertReturningId(
          `INSERT INTO operational_alerts (
            campaign_id, campaign_day_id, woreda_id, settlement_id, alert_code, category,
            severity, title, description, metric_value, threshold_value, dedup_key, status,
            first_detected_at, last_detected_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'OPEN',$13,$14)`,
          [
            campaignId,
            a.campaignDayId,
            a.woredaId,
            a.settlementId,
            a.alertCode,
            a.category,
            a.severity,
            a.title,
            a.description,
            a.metricValue,
            a.thresholdValue,
            a.dedupKey,
            now,
            now
          ]
        );
        newlyInserted++;
        if (a.woredaId && (a.severity === "CRITICAL" || a.severity === "HIGH")) {
          await notifyScopedReviewers(
            db,
            a.woredaId,
            ["SUPER_ADMIN", "REGIONAL_ADMIN", "REGIONAL_COORDINATOR", "ZONE_COORDINATOR", "WOREDA_ADMIN"],
            a.title,
            a.description,
            "EARLY_WARNING",
            "operational_alerts",
            alertId
          );
        }
        if (a.severity === "CRITICAL") {
          void sendEmailNotification(db, {
            eventKey: "IMPORTANT_SYSTEM_ALERT",
            variables: {
              campaign_year: meta.campaign ? String(meta.campaign.campaign_year) : "",
              campaign_round: meta.campaign ? meta.campaign.round_label || `Round ${meta.campaign.round_number}` : "",
              alert_title: a.title,
              alert_severity: a.severity,
              error_summary: a.description
            },
            dedupKey: `sys_alert:${a.dedupKey}`
          }).catch(() => void 0);
        }
      } else {
        await db.execute(
          `UPDATE operational_alerts SET title = $1, description = $2, metric_value = $3, severity = $4, last_detected_at = $5 WHERE id = $6`,
          [a.title, a.description, a.metricValue, a.severity, now, existing.id]
        );
      }
    }
    return { detectedCount: detected.length, newlyInserted };
  }
  router.post("/early-warnings/scan", requirePermission("alert:manage"), async (req, res) => {
    const actor = req.authUser;
    const campaignId = Number(req.body?.campaignId || req.query.campaignId || 1);
    const result = await runEarlyWarningScan(campaignId);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "EARLY_WARNING_SCAN",
      entityType: "operational_alerts",
      afterState: { campaignId, ...result },
      req
    });
    res.json(result);
  });
  router.get("/early-warnings", requireSettingVisible("earlyWarnings"), requirePermission("alert:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const runScan = req.query.scan !== "false";
    const status = req.query.status ? String(req.query.status) : null;
    const severity = req.query.severity ? String(req.query.severity) : null;
    const category = req.query.category ? String(req.query.category) : null;
    if (runScan) {
      await runEarlyWarningScan(campaignId);
    }
    const params = [campaignId];
    let idx = 2;
    let where = "oa.campaign_id = $1";
    if (status) {
      where += ` AND oa.status = $${idx++}`;
      params.push(status);
    }
    if (severity) {
      where += ` AND oa.severity = $${idx++}`;
      params.push(severity);
    }
    if (category) {
      where += ` AND oa.category = $${idx++}`;
      params.push(category);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const scopeClause = scope.sql === "1=1" ? "1=1" : `(oa.woreda_id IS NULL OR ${scope.sql})`;
    const alerts = await db.query(
      `SELECT oa.*, w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name,
              cd.day_label, au.full_name AS acknowledged_by_name, ru.full_name AS resolved_by_name
       FROM operational_alerts oa
       LEFT JOIN woredas w ON w.id = oa.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = oa.settlement_id
       LEFT JOIN campaign_days cd ON cd.id = oa.campaign_day_id
       LEFT JOIN users au ON au.id = oa.acknowledged_by
       LEFT JOIN users ru ON ru.id = oa.resolved_by
       WHERE ${where} AND ${scopeClause}
       ORDER BY CASE oa.status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 ELSE 2 END,
                CASE oa.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                oa.last_detected_at DESC
       LIMIT 300`,
      [...params, ...scope.params]
    );
    const counts = {
      total: alerts.length,
      open: alerts.filter((a) => a.status === "OPEN").length,
      acknowledged: alerts.filter((a) => a.status === "ACKNOWLEDGED").length,
      resolved: alerts.filter((a) => a.status === "RESOLVED").length,
      critical: alerts.filter((a) => a.severity === "CRITICAL" && a.status !== "RESOLVED").length,
      high: alerts.filter((a) => a.severity === "HIGH" && a.status !== "RESOLVED").length
    };
    res.json({ alerts, counts });
  });
  router.post("/early-warnings/:id/acknowledge", requireSettingVisible("earlyWarnings"), requirePermission("alert:manage"), async (req, res) => {
    const actor = req.authUser;
    const alertId = Number(req.params.id);
    const note = String(req.body?.note || "").trim();
    const alert = await db.queryOne(
      `SELECT id, woreda_id, status FROM operational_alerts WHERE id = $1`,
      [alertId]
    );
    if (!alert) {
      res.status(404).json({ detail: "Operational alert not found." });
      return;
    }
    if (alert.woreda_id && !await canAccessWoreda(db, actor, alert.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE operational_alerts SET status = 'ACKNOWLEDGED', acknowledged_by = $1, acknowledged_at = $2, acknowledgement_note = $3 WHERE id = $4`,
      [actor.id, now, note || "Acknowledged by coordinator", alertId]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "EARLY_WARNING_ACKNOWLEDGED",
      entityType: "operational_alerts",
      entityId: alertId,
      afterState: { note },
      req
    });
    res.json({ ok: true });
  });
  router.post("/early-warnings/:id/resolve", requireSettingVisible("earlyWarnings"), requirePermission("alert:manage"), async (req, res) => {
    const actor = req.authUser;
    const alertId = Number(req.params.id);
    const note = String(req.body?.note || "").trim();
    if (note.length < 3) {
      res.status(400).json({ detail: "A resolution note (at least 3 characters) is required." });
      return;
    }
    const alert = await db.queryOne(
      `SELECT id, woreda_id FROM operational_alerts WHERE id = $1`,
      [alertId]
    );
    if (!alert) {
      res.status(404).json({ detail: "Operational alert not found." });
      return;
    }
    if (alert.woreda_id && !await canAccessWoreda(db, actor, alert.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE operational_alerts SET status = 'RESOLVED', resolved_by = $1, resolved_at = $2, resolution_note = $3 WHERE id = $4`,
      [actor.id, now, note, alertId]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "EARLY_WARNING_RESOLVED",
      entityType: "operational_alerts",
      entityId: alertId,
      afterState: { note },
      req
    });
    res.json({ ok: true });
  });
  router.get("/gis-monitoring", async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);
    const settlements = await db.query(
      `SELECT s.id AS settlement_id, s.name AS settlement_name, s.kebele_name,
              s.latitude, s.longitude, s.coords_verified, s.is_security_affected,
              w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              saa.accessibility_status, COALESCE(saa.unreached_population, 0) AS unreached_population,
              saa.security_classification, saa.operational_remarks,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN security_affected_areas saa ON saa.settlement_id = s.id AND saa.campaign_id = $1
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.settlement_id = s.id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE s.is_active = 1 AND ${filter.sql}
       GROUP BY s.id, w.id, z.id, r.id, saa.accessibility_status, saa.unreached_population, saa.security_classification, saa.operational_remarks
       ORDER BY s.coords_verified DESC, z.name, w.name, s.name`,
      [campaignId, ...filter.params]
    );
    const woredas = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              (SELECT COUNT(*) FROM security_affected_areas saa2 WHERE saa2.campaign_id = $1 AND saa2.woreda_id = w.id) AS security_settlements_count,
              (SELECT COUNT(*) FROM security_affected_areas saa3 WHERE saa3.campaign_id = $1 AND saa3.woreda_id = w.id AND saa3.accessibility_status = 'INACCESSIBLE') AS inaccessible_count
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.id, z.name, r.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...filter.params]
    );
    const verifiedSettlements = settlements.filter(
      (s) => Boolean(s.coords_verified) && s.latitude != null && s.longitude != null
    );
    const unverifiedCount = settlements.length - verifiedSettlements.length;
    res.json({
      coordinatesAudit: {
        totalSettlements: settlements.length,
        verifiedCoordinatesCount: verifiedSettlements.length,
        unverifiedCoordinatesCount: unverifiedCount,
        boundariesVerified: false,
        notice: unverifiedCount > 0 ? `${unverifiedCount} settlement(s) do not yet have verified field GPS coordinates and are listed in the pending registry below rather than plotted at synthetic coordinates.` : "All settlements in scope have verified field GPS coordinates."
      },
      mappedPoints: verifiedSettlements.map((s) => ({
        ...s,
        coords_verified: true,
        latitude: Number(s.latitude),
        longitude: Number(s.longitude)
      })),
      unmappedSettlements: settlements.filter((s) => !Boolean(s.coords_verified) || s.latitude == null || s.longitude == null),
      woredas: woredas.map((w) => {
        const target = Number(w.planned_target || 0);
        const vacc = Number(w.vaccinated_0_59m || 0);
        return {
          ...w,
          planned_target: target,
          vaccinated_0_59m: vacc,
          coverage_pct: target > 0 ? Number((vacc / target * 100).toFixed(1)) : 0
        };
      })
    });
  });
  router.get("/annual-overview", async (req, res) => {
    const user = req.authUser;
    const requestedYear = req.query.year ? Number(req.query.year) : null;
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;
    const newUnitId = req.query.newUnitId ? Number(req.query.newUnitId) : null;
    const structureCtx = await resolveStructureSelection(
      db,
      user,
      req.query.structure,
      zoneTownCity,
      administration,
      newUnitId
    );
    const yearRow = requestedYear ? await db.queryOne(`SELECT * FROM campaign_years WHERE year = $1`, [requestedYear]) : await db.queryOne(
      `SELECT * FROM campaign_years ORDER BY is_default DESC, is_active DESC, year DESC LIMIT 1`
    );
    const targetYear = Number(yearRow?.year || requestedYear || (/* @__PURE__ */ new Date()).getFullYear());
    const yearCampaigns = await db.query(
      `SELECT c.*, COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.is_active, CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END) AS round_is_active
       FROM campaigns c
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       WHERE c.campaign_year = $1
       ORDER BY c.round_number ASC, c.id ASC`,
      [targetYear]
    );
    const computeRoundStats = async (c) => {
      const cid = Number(c.id);
      const filter = buildGeoFilterClause(
        user,
        2,
        structureCtx.isNew ? null : regionId,
        structureCtx.isNew ? null : zoneId,
        structureCtx.isNew ? null : woredaId,
        structureCtx.allowedOldWoredaIds
      );
      const meta = await getCampaignMeta(db, cid);
      const geoTotals = await db.queryOne(
        `SELECT COUNT(DISTINCT w.id) AS total_woredas,
                COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
         FROM woredas w
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
         WHERE w.is_active = 1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );
      const vaccRow = await db.queryOne(
        `SELECT COUNT(DISTINCT dr.id) AS total_reports,
                SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
                SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
                SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS v0_11,
                COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v12_59,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60_120,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_60_120m_vaccinated_before), 0) AS vb_total,
                COALESCE(SUM(vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_not_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS nvb_total
         FROM daily_reports dr
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
        [cid, ...filter.params]
      );
      const vacRows = await db.query(
        `SELECT vi.vaccine_type, COALESCE(SUM(vi.vials_used), 0) AS vials_used, AVG(vi.computed_wastage_rate_pct) AS avg_wastage
         FROM vaccine_inventory vi
         JOIN daily_reports dr ON dr.id = vi.daily_report_id
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         WHERE dr.campaign_id = $1 AND ${filter.sql}
         GROUP BY vi.vaccine_type`,
        [cid, ...filter.params]
      );
      const survRows = await db.query(
        `SELECT sa.alert_type, COALESCE(SUM(sa.alert_count), 0) AS total_alerts
         FROM surveillance_alerts sa
         JOIN woredas w ON w.id = sa.woreda_id
         JOIN zones z ON z.id = w.zone_id
         WHERE sa.campaign_id = $1 AND ${filter.sql}
         GROUP BY sa.alert_type`,
        [cid, ...filter.params]
      );
      const zdRow = await db.queryOne(
        `SELECT COALESCE(SUM(zd.identified_count), 0) AS id_cnt, COALESCE(SUM(zd.vaccinated_count), 0) AS vacc_cnt
         FROM zero_dose_records zd JOIN woredas w ON w.id = zd.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE zd.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );
      const socRow = await db.queryOne(
        `SELECT COALESCE(SUM(sm.households_visited), 0) AS hh
         FROM social_mobilization_records sm JOIN woredas w ON w.id = sm.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE sm.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );
      const secRow = await db.queryOne(
        `SELECT SUM(CASE WHEN saa.accessibility_status = 'INACCESSIBLE' THEN 1 ELSE 0 END) AS inacc,
                COALESCE(SUM(saa.unreached_population), 0) AS unreached
         FROM security_affected_areas saa JOIN woredas w ON w.id = saa.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE saa.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );
      const totalWoredas = structureCtx.isNew ? structureCtx.structureMeta.totalUnits : Number(geoTotals?.total_woredas || 0);
      const plannedTarget = Number(geoTotals?.total_planned_target || 0);
      const v059 = Number(vaccRow?.v0_11 || 0) + Number(vaccRow?.v12_59 || 0);
      const v60120 = Number(vaccRow?.v60_120 || 0);
      const totalReports = Number(vaccRow?.total_reports || 0);
      const draftReports = Number(vaccRow?.draft_reports || 0);
      const submittedReports = Math.max(0, totalReports - draftReports);
      const approvedReports = Number(vaccRow?.approved_reports || 0);
      const expectedReports = (structureCtx.isNew ? structureCtx.structureMeta.mappedUnitsCount : totalWoredas) * meta.elapsedDaysCount;
      const nopv2 = vacRows.find((r) => r.vaccine_type === "nOPV2");
      const bopv = vacRows.find((r) => r.vaccine_type === "bOPV");
      const afp = survRows.find((r) => r.alert_type === "AFP");
      const aefi = survRows.find((r) => r.alert_type === "AEFI");
      return {
        campaignId: cid,
        code: String(c.code),
        name: String(c.name),
        roundNumber: Number(c.round_number),
        roundLabel: String(c.effective_round_label || `Round ${c.round_number}`),
        status: String(c.status),
        isActive: Boolean(c.round_is_active),
        startDate: String(c.start_date),
        endDate: String(c.end_date),
        totalWoredas,
        plannedTarget,
        vaccinated0_11m: Number(vaccRow?.v0_11 || 0),
        vaccinated12_59m: Number(vaccRow?.v12_59 || 0),
        vaccinated0_59m: v059,
        vaccinated60_120m: v60120,
        coveragePct: plannedTarget > 0 ? Number((v059 / plannedTarget * 100).toFixed(1)) : 0,
        vaccinatedBeforeTotal: Number(vaccRow?.vb_total || 0),
        notVaccinatedBeforeTotal: Number(vaccRow?.nvb_total || 0),
        expectedReports,
        submittedReports,
        approvedReports,
        completenessPct: expectedReports > 0 ? Number((submittedReports / expectedReports * 100).toFixed(1)) : 0,
        nopv2UsedVials: Number(nopv2?.vials_used || 0),
        nopv2WastagePct: nopv2?.avg_wastage != null ? Number(Number(nopv2.avg_wastage).toFixed(2)) : 0,
        bopvUsedVials: Number(bopv?.vials_used || 0),
        bopvWastagePct: bopv?.avg_wastage != null ? Number(Number(bopv.avg_wastage).toFixed(2)) : 0,
        afpTotal: Number(afp?.total_alerts || 0),
        aefiTotal: Number(aefi?.total_alerts || 0),
        zeroDoseIdentified: Number(zdRow?.id_cnt || 0),
        zeroDoseVaccinated: Number(zdRow?.vacc_cnt || 0),
        householdsVisited: Number(socRow?.hh || 0),
        inaccessibleSettlements: Number(secRow?.inacc || 0),
        unreachedPopulation: Number(secRow?.unreached || 0)
      };
    };
    const r1Camp = yearCampaigns.find((c) => Number(c.round_number) === 1) || null;
    const r2Camp = yearCampaigns.find((c) => Number(c.round_number) === 2) || null;
    const round1 = r1Camp ? await computeRoundStats(r1Camp) : null;
    const round2 = r2Camp ? await computeRoundStats(r2Camp) : null;
    const r1Id = round1?.campaignId || -1;
    const r2Id = round2?.campaignId || -1;
    let mappedZoneComparison = [];
    if (!structureCtx.isNew) {
      const zoneFilter = buildGeoFilterClause(user, 3, regionId, zoneId, woredaId);
      const zoneRows = await db.query(
        `SELECT z.id AS zone_id, z.name AS zone_name,
                COALESCE((SELECT SUM(ct1.total_planned_target) FROM campaign_targets ct1 JOIN woredas w1 ON w1.id = ct1.woreda_id WHERE ct1.campaign_id = $1 AND ct1.settlement_id IS NULL AND w1.zone_id = z.id), 0) AS r1_target,
                COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $2 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS r2_target,
                COALESCE(SUM(CASE WHEN dr.campaign_id = $1 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r1_v059,
                COALESCE(SUM(CASE WHEN dr.campaign_id = $2 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r2_v059
         FROM zones z
         JOIN woredas w ON w.zone_id = z.id
         LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.settlement_id IS NULL AND dr.campaign_id IN ($1, $2)
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE w.is_active = 1 AND ${zoneFilter.sql}
         GROUP BY z.id, z.name
         ORDER BY z.name`,
        [r1Id, r2Id, ...zoneFilter.params]
      );
      mappedZoneComparison = zoneRows.map((zr) => {
        const zR1Target = Number(zr.r1_target || 0);
        const zR2Target = Number(zr.r2_target || 0);
        const zR1V = Number(zr.r1_v059 || 0);
        const zR2V = Number(zr.r2_v059 || 0);
        return {
          zoneId: Number(zr.zone_id),
          zoneName: String(zr.zone_name),
          r1Target: zR1Target,
          r1Vaccinated0_59m: zR1V,
          r1CoveragePct: zR1Target > 0 ? Number((zR1V / zR1Target * 100).toFixed(1)) : 0,
          r2Target: zR2Target,
          r2Vaccinated0_59m: zR2V,
          r2CoveragePct: zR2Target > 0 ? Number((zR2V / zR2Target * 100).toFixed(1)) : 0,
          combinedTarget: zR1Target + zR2Target,
          combinedVaccinated0_59m: zR1V + zR2V
        };
      });
    } else {
      const adminGroups = /* @__PURE__ */ new Map();
      for (const u of structureCtx.units) {
        const key = `${u.zone_town_city}|||${u.administration}`;
        let g = adminGroups.get(key);
        if (!g) {
          g = { fullName: u.administration_full_name, mappedIds: /* @__PURE__ */ new Set() };
          adminGroups.set(key, g);
        }
        if (u.mapping_status === "CONFIRMED" && u.old_woreda_id != null) {
          g.mappedIds.add(Number(u.old_woreda_id));
        }
      }
      const wMetrics = /* @__PURE__ */ new Map();
      if (structureCtx.allowedOldWoredaIds && structureCtx.allowedOldWoredaIds.length > 0) {
        const ph = structureCtx.allowedOldWoredaIds.map((_, i) => `$${i + 3}`).join(", ");
        const rows = await db.query(
          `SELECT w.id AS woreda_id,
                  COALESCE((SELECT SUM(ct1.total_planned_target) FROM campaign_targets ct1 WHERE ct1.campaign_id = $1 AND ct1.woreda_id = w.id AND ct1.settlement_id IS NULL), 0) AS r1_t,
                  COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 WHERE ct2.campaign_id = $2 AND ct2.woreda_id = w.id AND ct2.settlement_id IS NULL), 0) AS r2_t,
                  COALESCE(SUM(CASE WHEN dr.campaign_id = $1 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r1_v,
                  COALESCE(SUM(CASE WHEN dr.campaign_id = $2 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r2_v
           FROM woredas w
           LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.settlement_id IS NULL AND dr.campaign_id IN ($1, $2)
           LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
           WHERE w.id IN (${ph})
           GROUP BY w.id`,
          [r1Id, r2Id, ...structureCtx.allowedOldWoredaIds]
        );
        for (const r of rows) {
          wMetrics.set(Number(r.woreda_id), {
            r1T: Number(r.r1_t || 0),
            r2T: Number(r.r2_t || 0),
            r1V: Number(r.r1_v || 0),
            r2V: Number(r.r2_v || 0)
          });
        }
      }
      let idxCounter = 1;
      for (const g of adminGroups.values()) {
        let r1T = 0;
        let r2T = 0;
        let r1V = 0;
        let r2V = 0;
        for (const wid of g.mappedIds) {
          const m = wMetrics.get(wid);
          if (m) {
            r1T += m.r1T;
            r2T += m.r2T;
            r1V += m.r1V;
            r2V += m.r2V;
          }
        }
        mappedZoneComparison.push({
          zoneId: idxCounter++,
          zoneName: g.fullName,
          r1Target: r1T,
          r1Vaccinated0_59m: r1V,
          r1CoveragePct: r1T > 0 ? Number((r1V / r1T * 100).toFixed(1)) : 0,
          r2Target: r2T,
          r2Vaccinated0_59m: r2V,
          r2CoveragePct: r2T > 0 ? Number((r2V / r2T * 100).toFixed(1)) : 0,
          combinedTarget: r1T + r2T,
          combinedVaccinated0_59m: r1V + r2V
        });
      }
    }
    const r1Target = round1?.plannedTarget || 0;
    const r2Target = round2?.plannedTarget || 0;
    const r1Vacc = round1?.vaccinated0_59m || 0;
    const r2Vacc = round2?.vaccinated0_59m || 0;
    const totalTargetSum = r1Target + r2Target;
    const totalDoses0_59m = r1Vacc + r2Vacc;
    const totalExpected = (round1?.expectedReports || 0) + (round2?.expectedReports || 0);
    const totalSubmitted = (round1?.submittedReports || 0) + (round2?.submittedReports || 0);
    const totalApproved = (round1?.approvedReports || 0) + (round2?.approvedReports || 0);
    res.json({
      structureMeta: structureCtx.structureMeta,
      year: targetYear,
      yearMeta: yearRow ? {
        id: Number(yearRow.id),
        year: Number(yearRow.year),
        name: String(yearRow.name),
        status: String(yearRow.status),
        isActive: Boolean(yearRow.is_active),
        isDefault: Boolean(yearRow.is_default)
      } : null,
      round1,
      round2,
      combined: {
        totalTargetSum,
        maxRoundTarget: Math.max(r1Target, r2Target),
        totalDoses0_59m,
        totalDoses60_120m: (round1?.vaccinated60_120m || 0) + (round2?.vaccinated60_120m || 0),
        combinedCoveragePct: totalTargetSum > 0 ? Number((totalDoses0_59m / totalTargetSum * 100).toFixed(1)) : 0,
        expectedReports: totalExpected,
        submittedReports: totalSubmitted,
        approvedReports: totalApproved,
        completenessPct: totalExpected > 0 ? Number((totalSubmitted / totalExpected * 100).toFixed(1)) : 0,
        nopv2UsedVials: (round1?.nopv2UsedVials || 0) + (round2?.nopv2UsedVials || 0),
        bopvUsedVials: (round1?.bopvUsedVials || 0) + (round2?.bopvUsedVials || 0),
        afpTotal: (round1?.afpTotal || 0) + (round2?.afpTotal || 0),
        aefiTotal: (round1?.aefiTotal || 0) + (round2?.aefiTotal || 0),
        zeroDoseVaccinated: (round1?.zeroDoseVaccinated || 0) + (round2?.zeroDoseVaccinated || 0),
        householdsVisited: (round1?.householdsVisited || 0) + (round2?.householdsVisited || 0)
      },
      zoneComparison: mappedZoneComparison
    });
  });
}

// server/routes/systemAdmin.ts
import crypto6 from "node:crypto";
import fs8 from "node:fs";
import path8 from "node:path";
import zlib from "node:zlib";
import multer2 from "multer";

// server/services/backupService.ts
import crypto5 from "node:crypto";
import fs7 from "node:fs";
import path7 from "node:path";
var BACKUP_APP_VERSION = "2.0.0";
var REQUIRED_CORE_TABLES = [
  "regions",
  "zones",
  "woredas",
  "roles",
  "permissions",
  "role_permissions",
  "users",
  "user_geographical_assignments",
  "campaigns",
  "system_settings"
];
var NON_EMPTY_CORE_TABLES = /* @__PURE__ */ new Set([
  "regions",
  "zones",
  "woredas",
  "roles",
  "permissions",
  "role_permissions",
  "users"
]);
var SNAPSHOT_TABLES = [
  { name: "schema_migrations", orderBy: "version" },
  { name: "regions", orderBy: "id" },
  { name: "zones", orderBy: "id" },
  { name: "woredas", orderBy: "id" },
  { name: "settlements", orderBy: "id" },
  { name: "administrative_structures", orderBy: "id" },
  { name: "administrative_structure_units", orderBy: "id" },
  { name: "administrative_import_history", orderBy: "id" },
  { name: "administrative_unit_mappings", orderBy: "id" },
  { name: "roles", orderBy: "id" },
  { name: "permissions", orderBy: "id" },
  { name: "role_permissions" },
  { name: "users", orderBy: "id" },
  { name: "user_invitations", orderBy: "id" },
  { name: "user_geographical_assignments", orderBy: "id" },
  { name: "password_reset_tokens", orderBy: "id" },
  { name: "campaign_years", orderBy: "id" },
  { name: "campaigns", orderBy: "id" },
  { name: "campaign_rounds", orderBy: "id" },
  { name: "campaign_days", orderBy: "id" },
  { name: "campaign_targets", orderBy: "id" },
  { name: "import_batches", orderBy: "id" },
  { name: "excel_sync_jobs", orderBy: "id" },
  { name: "excel_sync_changes", orderBy: "id" },
  { name: "daily_reports", orderBy: "id" },
  { name: "vaccination_records", orderBy: "id" },
  { name: "report_submissions", orderBy: "id" },
  { name: "report_approvals", orderBy: "id" },
  { name: "report_correction_requests", orderBy: "id" },
  { name: "vaccine_inventory", orderBy: "id" },
  { name: "vaccine_transactions", orderBy: "id" },
  { name: "surveillance_alerts", orderBy: "id" },
  { name: "security_affected_areas", orderBy: "id" },
  { name: "zero_dose_records", orderBy: "id" },
  { name: "under_vaccinated_records", orderBy: "id" },
  { name: "vaccination_teams", orderBy: "id" },
  { name: "social_mobilization_records", orderBy: "id" },
  { name: "operational_alerts", orderBy: "id" },
  { name: "system_settings", orderBy: "key" },
  { name: "branding_settings", orderBy: "id" },
  { name: "branding_assets", orderBy: "id" },
  { name: "branding_history", orderBy: "id" },
  { name: "role_settings_visibility", orderBy: "id" },
  { name: "smtp_configurations", orderBy: "id" },
  { name: "email_notification_settings", orderBy: "event_key" },
  { name: "email_templates", orderBy: "event_key" },
  { name: "email_delivery_logs", orderBy: "id" },
  { name: "notifications", orderBy: "id" },
  { name: "audit_logs", orderBy: "id" }
];
var DEFAULT_SCHEDULE_CONFIG = {
  enabled: false,
  intervalHours: 24,
  retentionCount: 15,
  lastRunAt: null,
  nextRunAt: null
};
var METADATA_SCALAR_KEYS = /* @__PURE__ */ new Set([
  "metadata",
  "tables",
  "data",
  "app",
  "appversion",
  "version",
  "schemaversion",
  "dialect",
  "checksum",
  "checksum_sha256",
  "createdat",
  "createdby",
  "exportedat",
  "timestamp",
  "note",
  "notes"
]);
function normalizeSnapshotPayload(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const raw = snapshot;
  const nestedDataMeta = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? raw.data.metadata : void 0;
  const rawMetaObj = raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? raw.metadata : nestedDataMeta && typeof nestedDataMeta === "object" && !Array.isArray(nestedDataMeta) ? nestedDataMeta : {};
  const metadata = {
    ...rawMetaObj,
    app: rawMetaObj.app ?? (typeof raw.app === "string" ? raw.app : void 0),
    appVersion: rawMetaObj.appVersion ?? (typeof raw.appVersion === "string" ? raw.appVersion : typeof raw.version === "string" ? raw.version : void 0),
    schemaVersion: rawMetaObj.schemaVersion ?? (typeof raw.schemaVersion === "number" ? raw.schemaVersion : void 0),
    dialect: rawMetaObj.dialect ?? (typeof raw.dialect === "string" ? raw.dialect : void 0)
  };
  const tables = {};
  const hasWrappedContainer = raw.tables && typeof raw.tables === "object" && !Array.isArray(raw.tables) || raw.data && typeof raw.data === "object" && !Array.isArray(raw.data);
  const absorb = (obj, skipScalars) => {
    for (const [k, v] of Object.entries(obj)) {
      const normalizedKey = k.trim().toLowerCase();
      if (METADATA_SCALAR_KEYS.has(normalizedKey)) continue;
      if (skipScalars && !Array.isArray(v)) continue;
      tables[normalizedKey] = v;
    }
  };
  if (hasWrappedContainer) {
    if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) {
      absorb(raw.data, false);
    }
    if (raw.tables && typeof raw.tables === "object" && !Array.isArray(raw.tables)) {
      absorb(raw.tables, false);
    }
  } else {
    absorb(raw, false);
  }
  return { metadata, tables };
}
async function buildCompleteSnapshotPayload(db, actorUsername, backupType = "COMPLETE_FULL_BACKUP") {
  const migrations = await db.query(
    `SELECT version, name, applied_at FROM schema_migrations ORDER BY version`
  ).catch(() => []);
  const payload = {
    metadata: {
      app: "OHB-PCMS",
      appVersion: BACKUP_APP_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      dialect: db.dialect,
      migrations,
      requiredTables: REQUIRED_CORE_TABLES,
      backupType,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      createdBy: actorUsername,
      note: "Complete OHB-PCMS backup covering operational vaccination data, surveillance, security areas, teams, vaccines, New & Old administrative structures, roles, permissions, user accounts, invitations, branding, SMTP/email configs, and system settings."
    }
  };
  for (const tbl of SNAPSHOT_TABLES) {
    const orderSql = tbl.orderBy ? ` ORDER BY ${tbl.orderBy}` : "";
    const rows = await db.query(`SELECT * FROM ${tbl.name}${orderSql}`);
    payload[tbl.name] = Array.isArray(rows) ? rows : [];
  }
  return payload;
}
function validateBackupPayload(db, snapshot, options) {
  const errors = [];
  const warnings = [];
  const tableCounts = {};
  const missingRequiredTables = [];
  let totalRows = 0;
  const parsed = normalizeSnapshotPayload(snapshot);
  if (!parsed) {
    return {
      valid: false,
      errors: ["Backup archive root must be a valid JSON object."],
      warnings: [],
      metadata: {},
      checksumMatch: false,
      checksumVerified: null,
      dialect: db.dialect,
      sourceDialect: "unknown",
      schemaVersion: 0,
      currentSchemaVersion: CURRENT_SCHEMA_VERSION,
      appVersion: BACKUP_APP_VERSION,
      missingRequiredTables: [...REQUIRED_CORE_TABLES],
      compatibility: {
        appMatch: false,
        dialectMatch: false,
        sourceDialect: "unknown",
        targetDialect: db.dialect,
        sourceSchemaVersion: 0,
        targetSchemaVersion: CURRENT_SCHEMA_VERSION,
        checksumVerified: null
      },
      tableCounts: {},
      totalRows: 0,
      validatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  const { metadata: meta, tables: record } = parsed;
  const appMatch = meta.app === "OHB-PCMS";
  if (!appMatch) {
    errors.push("Invalid backup archive: missing or mismatched OHB-PCMS metadata header.");
  }
  let checksumVerified = null;
  if (options?.expectedChecksum) {
    checksumVerified = options.expectedChecksum === options.actualChecksum;
    if (!checksumVerified) {
      errors.push("SHA-256 checksum verification failed: backup file may have been modified or corrupted.");
    }
  }
  const sourceDialect = String(meta.dialect || "unknown");
  const dialectMatch = sourceDialect === db.dialect;
  if (sourceDialect !== "unknown" && !dialectMatch) {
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
  const validDatasetRows = /* @__PURE__ */ new Map();
  for (const [key, val] of Object.entries(record)) {
    if (!Array.isArray(val)) {
      errors.push(`Corrupted dataset format for table "${key}": expected array of rows.`);
      continue;
    }
    const invalidRow = val.some((row) => !row || typeof row !== "object" || Array.isArray(row));
    if (invalidRow) {
      errors.push(`Corrupted row entry detected inside table "${key}".`);
      continue;
    }
    const typedRows = val;
    validDatasetRows.set(key, typedRows);
    tableCounts[key] = typedRows.length;
    totalRows += typedRows.length;
  }
  const regions = validDatasetRows.get("regions") || [];
  const zones = validDatasetRows.get("zones") || [];
  const woredas = validDatasetRows.get("woredas") || [];
  const roles = validDatasetRows.get("roles") || [];
  const permissions = validDatasetRows.get("permissions") || [];
  const rolePermissions = validDatasetRows.get("role_permissions") || [];
  const users = validDatasetRows.get("users") || [];
  const geoAssignments = validDatasetRows.get("user_geographical_assignments") || [];
  const campaigns = validDatasetRows.get("campaigns") || [];
  const adminStructures = validDatasetRows.get("administrative_structures");
  const adminUnits = validDatasetRows.get("administrative_structure_units");
  const adminMappings = validDatasetRows.get("administrative_unit_mappings");
  const regionIds = new Set(regions.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0));
  const zoneIds = new Set(zones.map((z) => Number(z.id)).filter((n) => Number.isFinite(n) && n > 0));
  const woredaIds = new Set(woredas.map((w) => Number(w.id)).filter((n) => Number.isFinite(n) && n > 0));
  const roleIds = /* @__PURE__ */ new Set();
  const superAdminRoleIds = /* @__PURE__ */ new Set();
  for (const r of roles) {
    const rid = Number(r.id);
    if (!Number.isFinite(rid) || rid <= 0 || !r.code || !r.name) {
      errors.push('Invalid role row detected in "roles" dataset (missing id, code, or name).');
      continue;
    }
    roleIds.add(rid);
    if (String(r.code).toUpperCase() === "SUPER_ADMIN") {
      superAdminRoleIds.add(rid);
    }
  }
  if (roles.length > 0 && superAdminRoleIds.size === 0) {
    errors.push('Backup archive "roles" dataset must include the SUPER_ADMIN role.');
  }
  const permIds = /* @__PURE__ */ new Set();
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
  const userIds = /* @__PURE__ */ new Set();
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
    const unitIds = /* @__PURE__ */ new Set();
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
    warnings.push("Archive pre-dates New/Old Oromia Administrative Structures; existing administrative structures will be retained.");
  }
  if (!Array.isArray(record.user_invitations)) {
    warnings.push("Archive pre-dates automated user invitations table; user_invitations will be left intact.");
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
      checksumVerified
    },
    tableCounts,
    totalRows,
    validatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function createSnapshotFile(db, actorId, actorUsername, backupType, notes, isAutomatic = false) {
  const backupDir = getBackupDir();
  fs7.mkdirSync(backupDir, { recursive: true });
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const suffix = crypto5.randomBytes(3).toString("hex");
  const fileName = `ohb_pcms_full_backup_${stamp}_${suffix}.json`;
  const filePath = path7.resolve(backupDir, path7.basename(fileName));
  const snapshot = await buildCompleteSnapshotPayload(db, actorUsername, backupType);
  const payloadText = JSON.stringify(snapshot, null, 2);
  fs7.writeFileSync(filePath, payloadText, "utf8");
  const checksum = crypto5.createHash("sha256").update(payloadText).digest("hex");
  const sizeBytes = Buffer.byteLength(payloadText, "utf8");
  let validation;
  try {
    const writtenRaw = fs7.readFileSync(filePath, "utf8");
    const diskChecksum = crypto5.createHash("sha256").update(writtenRaw).digest("hex");
    const diskParsed = JSON.parse(writtenRaw);
    validation = validateBackupPayload(db, diskParsed, {
      expectedChecksum: checksum,
      actualChecksum: diskChecksum
    });
  } catch (err) {
    validation = {
      ...validateBackupPayload(db, null),
      errors: [err instanceof Error ? err.message : "Failed to verify written backup file on disk."]
    };
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!validation.valid) {
    if (fs7.existsSync(filePath)) {
      fs7.unlinkSync(filePath);
    }
    await db.execute(
      `INSERT INTO backup_records (
          backup_type, file_name, checksum_sha256, size_bytes, status, db_dialect,
          schema_version, app_version, validation_status, last_validated_at, validation_summary_json,
          is_automatic, triggered_by, notes
        ) VALUES ($1, $2, $3, $4, 'FAILED', $5, $6, $7, 'FAILED', $8, $9, $10, $11, $12)`,
      [
        backupType,
        path7.basename(fileName),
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
          warnings: validation.warnings
        }),
        isAutomatic ? 1 : 0,
        actorId,
        `Backup validation failed: ${validation.errors.join(" ")}`
      ]
    ).catch(() => void 0);
    throw new Error(`Backup archive failed integrity verification: ${validation.errors.join(" ")}`);
  }
  let sqliteCopyName = null;
  if (db.dialect === "sqlite" && backupType === "PRE_RESTORE_SAFETY") {
    const dbFile = resolveSqliteDbPath();
    if (fs7.existsSync(dbFile)) {
      sqliteCopyName = fileName.replace(/\.json$/i, ".db");
      const sqliteCopyPath = path7.resolve(backupDir, sqliteCopyName);
      await db.execute(`VACUUM INTO '${sqliteCopyPath.replace(/'/g, "''")}'`).catch(() => void 0);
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
      path7.basename(fileName),
      checksum,
      sizeBytes,
      db.dialect,
      CURRENT_SCHEMA_VERSION,
      BACKUP_APP_VERSION,
      validation.warnings.length > 0 ? "WARNINGS" : "VALIDATED",
      now,
      JSON.stringify({
        totalRows: validation.totalRows,
        tablesCount: Object.keys(validation.tableCounts).length,
        errors: validation.errors,
        warnings: validation.warnings
      }),
      isAutomatic ? 1 : 0,
      actorId,
      sqliteCopyName ? `${notes} (physical snapshot: ${sqliteCopyName})` : notes
    ]
  );
  return { id, fileName: path7.basename(fileName), filePath, checksum, sizeBytes, snapshot, validation };
}
var RESTORE_DELETE_ORDER = [
  "audit_logs",
  "email_delivery_logs",
  "notifications",
  "administrative_unit_mappings",
  "administrative_import_history",
  "administrative_structure_units",
  "administrative_structures",
  "report_approvals",
  "report_correction_requests",
  "report_submissions",
  "vaccination_records",
  "vaccine_inventory",
  "vaccine_transactions",
  "surveillance_alerts",
  "zero_dose_records",
  "under_vaccinated_records",
  "vaccination_teams",
  "social_mobilization_records",
  "operational_alerts",
  "security_affected_areas",
  "daily_reports",
  "excel_sync_changes",
  "excel_sync_jobs",
  "import_batches",
  "campaign_targets",
  "campaign_days",
  "campaign_rounds",
  "campaigns",
  "campaign_years",
  "user_geographical_assignments",
  "user_invitations",
  "password_reset_tokens",
  "settlements",
  "woredas",
  "zones",
  "regions",
  "role_settings_visibility",
  "branding_history",
  "branding_assets",
  "branding_settings",
  "smtp_configurations",
  "email_templates",
  "email_notification_settings",
  "system_settings"
];
var RESTORE_INSERT_ORDER = [
  "system_settings",
  "email_notification_settings",
  "email_templates",
  "smtp_configurations",
  "branding_settings",
  "branding_assets",
  "role_settings_visibility",
  "regions",
  "zones",
  "woredas",
  "settlements",
  "administrative_structures",
  "administrative_structure_units",
  "administrative_unit_mappings",
  "administrative_import_history",
  "campaign_years",
  "campaigns",
  "campaign_rounds",
  "campaign_days",
  "campaign_targets",
  "import_batches",
  "excel_sync_jobs",
  "excel_sync_changes",
  "daily_reports",
  "security_affected_areas",
  "operational_alerts",
  "social_mobilization_records",
  "vaccination_teams",
  "under_vaccinated_records",
  "zero_dose_records",
  "surveillance_alerts",
  "vaccine_transactions",
  "vaccine_inventory",
  "vaccination_records",
  "report_submissions",
  "report_correction_requests",
  "report_approvals"
];
var USER_REF_COLUMNS = [
  "created_by",
  "submitted_by",
  "reviewed_by",
  "approved_by",
  "uploaded_by",
  "confirmed_by",
  "rolled_back_by",
  "actor_id",
  "actor_user_id",
  "requested_by",
  "responsible_officer_id",
  "recorded_by",
  "assigned_by",
  "invited_by",
  "imported_by",
  "mapped_by",
  "updated_by",
  "acknowledged_by",
  "resolved_by",
  "triggered_by_user_id"
];
var NOT_NULL_USER_REF_COLUMNS = /* @__PURE__ */ new Set(["submitted_by", "actor_id", "requested_by", "recipient_user_id"]);
async function insertRowsSanitized(tx, tableName, rows, validUserIds, fallbackActorId) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let inserted = 0;
  for (const rawRow of rows) {
    const row = { ...rawRow };
    for (const col of USER_REF_COLUMNS) {
      if (col in row && row[col] != null) {
        const uid = Number(row[col]);
        if (!validUserIds.has(uid)) {
          row[col] = NOT_NULL_USER_REF_COLUMNS.has(col) ? fallbackActorId : null;
        }
      }
    }
    if ("recipient_user_id" in row && row.recipient_user_id != null && !validUserIds.has(Number(row.recipient_user_id))) {
      continue;
    }
    if (tableName === "daily_reports" && row.approved_by != null && row.submitted_by != null && Number(row.approved_by) === Number(row.submitted_by)) {
      row.approved_by = null;
    }
    if (tableName === "excel_sync_jobs" && row.pre_import_backup_id != null) {
      const bExists = await tx.queryOne(`SELECT id FROM backup_records WHERE id = $1`, [Number(row.pre_import_backup_id)]);
      if (!bExists) row.pre_import_backup_id = null;
    }
    const keys = Object.keys(row).filter((k) => /^[a-zA-Z0-9_]+$/.test(k) && row[k] !== void 0);
    if (keys.length === 0) continue;
    const colsSql = keys.join(", ");
    const placeholders = keys.map((_, idx) => `$${idx + 1}`).join(", ");
    const values = keys.map((k) => row[k]);
    await tx.execute(`INSERT INTO ${tableName} (${colsSql}) VALUES (${placeholders})`, values);
    inserted++;
  }
  return inserted;
}
async function executeRestoreTransaction(db, snapshot, actorId, options) {
  const normalized = normalizeSnapshotPayload(snapshot);
  const src = normalized ? normalized.tables : snapshot;
  let tablesRestored = 0;
  let rowsRestored = 0;
  await db.transaction(async (tx) => {
    const existingAssignments = await tx.query(`SELECT * FROM user_geographical_assignments`);
    const existingActorRow = await tx.queryOne(`SELECT * FROM users WHERE id = $1`, [actorId]);
    const activeSessions = await tx.query(
      `SELECT * FROM user_sessions WHERE revoked_at IS NULL`
    );
    for (const tbl of RESTORE_DELETE_ORDER) {
      if (Array.isArray(src[tbl])) {
        await tx.execute(`DELETE FROM ${tbl}`);
      } else if (tbl === "user_geographical_assignments" && Array.isArray(src.woredas)) {
        await tx.execute(`DELETE FROM user_geographical_assignments`);
      }
    }
    const hasFullRbacDataset = Array.isArray(src.roles) && Array.isArray(src.permissions) && Array.isArray(src.role_permissions) && Array.isArray(src.users);
    if (hasFullRbacDataset) {
      await tx.execute(`DELETE FROM users`);
      await tx.execute(`DELETE FROM role_permissions`);
      await tx.execute(`DELETE FROM permissions`);
      await tx.execute(`DELETE FROM roles`);
      const emptyUsersSet = /* @__PURE__ */ new Set();
      rowsRestored += await insertRowsSanitized(
        tx,
        "roles",
        src.roles,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;
      rowsRestored += await insertRowsSanitized(
        tx,
        "permissions",
        src.permissions,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;
      rowsRestored += await insertRowsSanitized(
        tx,
        "role_permissions",
        src.role_permissions,
        emptyUsersSet,
        actorId
      );
      tablesRestored++;
      const snapshotUsers = src.users.map((u) => ({
        ...u,
        invitation_status: u.invitation_status || "ACTIVATED"
      }));
      rowsRestored += await insertRowsSanitized(tx, "users", snapshotUsers, emptyUsersSet, actorId);
      tablesRestored++;
      const restoredActor = await tx.queryOne(`SELECT id FROM users WHERE id = $1`, [actorId]);
      if (!restoredActor && existingActorRow) {
        const superRole = await tx.queryOne(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN'`);
        const emailExists = await tx.queryOne(`SELECT id FROM users WHERE LOWER(email) = LOWER($1)`, [
          String(existingActorRow.email || "")
        ]);
        const unameExists = await tx.queryOne(
          `SELECT id FROM users WHERE LOWER(username) = LOWER($1)`,
          [String(existingActorRow.username || "")]
        );
        if (superRole && !emailExists && !unameExists) {
          await insertRowsSanitized(
            tx,
            "users",
            [
              {
                ...existingActorRow,
                role_id: superRole.id,
                is_active: 1,
                invitation_status: existingActorRow.invitation_status || "ACTIVATED"
              }
            ],
            emptyUsersSet,
            actorId
          );
        }
      }
      const restoredUserIds = new Set((await tx.query(`SELECT id FROM users`)).map((u) => Number(u.id)));
      for (const sess of activeSessions) {
        if (restoredUserIds.has(Number(sess.user_id))) {
          await insertRowsSanitized(tx, "user_sessions", [sess], restoredUserIds, actorId);
        }
      }
    } else if (Array.isArray(src.users)) {
      const currentUsers = await tx.query(
        `SELECT id, username, email FROM users`
      );
      const existingById = new Set(currentUsers.map((u) => Number(u.id)));
      const existingByName = new Set(currentUsers.map((u) => u.username.toLowerCase()));
      const existingByEmail = new Set(currentUsers.map((u) => u.email.toLowerCase()));
      for (const u of src.users) {
        const uid = Number(u.id);
        const uname = String(u.username || "").toLowerCase();
        const uemail = String(u.email || "").toLowerCase();
        if (existingById.has(uid) || existingByName.has(uname) || existingByEmail.has(uemail)) continue;
        if (!u.password_hash) continue;
        const safeUser = {
          ...u,
          invitation_status: u.invitation_status || "ACTIVATED"
        };
        await insertRowsSanitized(tx, "users", [safeUser], existingById, actorId);
        existingById.add(uid);
        existingByName.add(uname);
        existingByEmail.add(uemail);
        rowsRestored++;
      }
      tablesRestored++;
    }
    const validUserIds = new Set((await tx.query(`SELECT id FROM users`)).map((u) => Number(u.id)));
    const effectiveFallbackActorId = validUserIds.has(actorId) ? actorId : Array.from(validUserIds)[0] ?? actorId;
    for (const tbl of RESTORE_INSERT_ORDER) {
      const rows = src[tbl];
      if (Array.isArray(rows)) {
        const count = await insertRowsSanitized(
          tx,
          tbl,
          rows,
          validUserIds,
          effectiveFallbackActorId
        );
        tablesRestored++;
        rowsRestored += count;
      }
    }
    const validRegionIds = new Set((await tx.query(`SELECT id FROM regions`)).map((r) => Number(r.id)));
    const validZoneIds = new Set((await tx.query(`SELECT id FROM zones`)).map((z) => Number(z.id)));
    const validWoredaIds = new Set((await tx.query(`SELECT id FROM woredas`)).map((w) => Number(w.id)));
    const validSettlementIds = new Set((await tx.query(`SELECT id FROM settlements`)).map((s) => Number(s.id)));
    const assignSource = Array.isArray(src.user_geographical_assignments) ? src.user_geographical_assignments : existingAssignments;
    const assignedUsersFromSource = /* @__PURE__ */ new Set();
    for (const ga of assignSource) {
      const uid = Number(ga.user_id);
      if (!validUserIds.has(uid)) continue;
      if (ga.region_id != null && !validRegionIds.has(Number(ga.region_id))) continue;
      if (ga.zone_id != null && !validZoneIds.has(Number(ga.zone_id))) continue;
      if (ga.woreda_id != null && !validWoredaIds.has(Number(ga.woreda_id))) continue;
      if (ga.settlement_id != null && !validSettlementIds.has(Number(ga.settlement_id))) continue;
      await insertRowsSanitized(tx, "user_geographical_assignments", [ga], validUserIds, effectiveFallbackActorId);
      assignedUsersFromSource.add(uid);
      rowsRestored++;
    }
    if (Array.isArray(src.user_geographical_assignments)) {
      tablesRestored++;
    }
    for (const preserved of existingAssignments) {
      const uid = Number(preserved.user_id);
      if (validUserIds.has(uid) && !assignedUsersFromSource.has(uid)) {
        if (preserved.scope_level === "NATIONAL") {
          await insertRowsSanitized(
            tx,
            "user_geographical_assignments",
            [{ ...preserved, id: void 0 }],
            validUserIds,
            effectiveFallbackActorId
          );
        }
      }
    }
    if (Array.isArray(src.user_invitations)) {
      const filteredInv = src.user_invitations.filter(
        (inv) => validUserIds.has(Number(inv.user_id))
      );
      rowsRestored += await insertRowsSanitized(
        tx,
        "user_invitations",
        filteredInv,
        validUserIds,
        effectiveFallbackActorId
      );
      tablesRestored++;
    }
    for (const postTbl of ["branding_history", "notifications", "audit_logs", "email_delivery_logs"]) {
      if (Array.isArray(src[postTbl])) {
        rowsRestored += await insertRowsSanitized(
          tx,
          postTbl,
          src[postTbl],
          validUserIds,
          effectiveFallbackActorId
        );
        tablesRestored++;
      }
    }
    if (options?.simulateFailure) {
      throw new Error("Simulated restore transaction failure for rollback verification.");
    }
    if (tx.dialect === "postgres") {
      const seqTables = [
        ...RESTORE_INSERT_ORDER,
        "roles",
        "permissions",
        "users",
        "user_sessions",
        "user_geographical_assignments",
        "user_invitations",
        "branding_history",
        "notifications",
        "audit_logs",
        "email_delivery_logs"
      ];
      for (const tbl of seqTables) {
        if (["system_settings", "email_notification_settings", "email_templates", "schema_migrations", "role_permissions"].includes(tbl)) continue;
        await tx.execute(`SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), COALESCE((SELECT MAX(id) FROM ${tbl}), 1), true)`).catch(() => void 0);
      }
    }
  });
  return { tablesRestored, rowsRestored };
}
async function verifyDatabaseIntegrity(db) {
  const details = [];
  if (db.dialect === "sqlite") {
    const ic = await db.query(`PRAGMA integrity_check`);
    if (!ic.length || ic[0].integrity_check !== "ok") {
      details.push(`SQLite integrity_check failed: ${JSON.stringify(ic)}`);
    }
    const fkc = await db.query(`PRAGMA foreign_key_check`);
    if (fkc.length > 0) {
      details.push(`SQLite foreign_key_check reported ${fkc.length} constraint violation(s).`);
    }
  }
  const regionsCnt = await db.queryOne(`SELECT COUNT(*) AS cnt FROM regions`);
  const rolesCnt = await db.queryOne(`SELECT COUNT(*) AS cnt FROM roles`);
  const permsCnt = await db.queryOne(`SELECT COUNT(*) AS cnt FROM permissions`);
  const rolePermsCnt = await db.queryOne(`SELECT COUNT(*) AS cnt FROM role_permissions`);
  const superAdminCnt = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN' AND u.is_active = 1`
  );
  const orphanUsersCnt = await db.queryOne(
    `SELECT COUNT(*) AS cnt FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE r.id IS NULL`
  );
  if (Number(regionsCnt?.cnt || 0) === 0) details.push("Post-restore check failed: regions table is empty.");
  if (Number(rolesCnt?.cnt || 0) === 0) details.push("Post-restore check failed: roles table is empty.");
  if (Number(permsCnt?.cnt || 0) === 0) details.push("Post-restore check failed: permissions table is empty.");
  if (Number(rolePermsCnt?.cnt || 0) === 0) details.push("Post-restore check failed: role_permissions table is empty.");
  if (Number(superAdminCnt?.cnt || 0) === 0) details.push("Post-restore check failed: no active SUPER_ADMIN user exists.");
  if (Number(orphanUsersCnt?.cnt || 0) > 0) details.push("Post-restore check failed: orphaned user role references detected.");
  return { ok: details.length === 0, details };
}
async function restoreSnapshotSafely(db, snapshot, options) {
  const validation = validateBackupPayload(db, snapshot, {
    expectedChecksum: options.expectedChecksum,
    actualChecksum: options.actualChecksum
  });
  if (!validation.valid) {
    throw new Error(`Backup validation failed: ${validation.errors.join(" ")}`);
  }
  const preBackup = await createSnapshotFile(
    db,
    options.actorId,
    options.actorUsername,
    "PRE_RESTORE_SAFETY",
    "Automatic pre-restore safety snapshot before database restoration"
  );
  try {
    const outcome = await executeRestoreTransaction(db, snapshot, options.actorId, {
      simulateFailure: options.simulateFailure
    });
    const integrity = await verifyDatabaseIntegrity(db);
    if (!integrity.ok) {
      throw new Error(`Post-restore integrity verification failed: ${integrity.details.join(" ")}`);
    }
    return {
      tablesRestored: outcome.tablesRestored,
      rowsRestored: outcome.rowsRestored,
      preRestoreBackupFile: preBackup.fileName,
      validation,
      integrityCheckOk: true
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Unknown restore failure";
    let rollbackSucceeded = false;
    let rollbackError = null;
    try {
      await executeRestoreTransaction(db, preBackup.snapshot, options.actorId);
      const postRollbackCheck = await verifyDatabaseIntegrity(db);
      if (!postRollbackCheck.ok) {
        throw new Error(postRollbackCheck.details.join(" "));
      }
      rollbackSucceeded = true;
    } catch (rbErr) {
      rollbackError = rbErr instanceof Error ? rbErr.message : "Rollback error";
    }
    await recordAuditLog(db, {
      actorUserId: options.actorId,
      actorUsername: options.actorUsername,
      action: rollbackSucceeded ? "DATABASE_RESTORE_FAILED_ROLLED_BACK" : "DATABASE_RESTORE_CRITICAL_FAILURE",
      entityType: "backup_records",
      entityId: preBackup.id,
      afterState: {
        error: errMsg,
        rollbackSucceeded,
        rollbackError,
        safetyBackupFile: preBackup.fileName
      }
    }).catch(() => void 0);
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
async function getBackupScheduleConfig(db) {
  const row = await db.queryOne(
    `SELECT value_json FROM system_settings WHERE key = 'backup_schedule_config'`
  );
  if (!row) return { ...DEFAULT_SCHEDULE_CONFIG };
  try {
    const parsed = JSON.parse(row.value_json);
    return {
      enabled: Boolean(parsed.enabled),
      intervalHours: Math.max(1, Math.min(720, Number(parsed.intervalHours || 24))),
      retentionCount: Math.max(1, Math.min(100, Number(parsed.retentionCount || 15))),
      lastRunAt: parsed.lastRunAt || null,
      nextRunAt: parsed.nextRunAt || null
    };
  } catch {
    return { ...DEFAULT_SCHEDULE_CONFIG };
  }
}
async function saveBackupScheduleConfig(db, config, actorId) {
  const existing = await getBackupScheduleConfig(db);
  const intervalHours = Math.max(1, Math.min(720, Number(config.intervalHours ?? existing.intervalHours)));
  const retentionCount = Math.max(1, Math.min(100, Number(config.retentionCount ?? existing.retentionCount)));
  const enabled = config.enabled !== void 0 ? Boolean(config.enabled) : existing.enabled;
  const lastRunAt = config.lastRunAt !== void 0 ? config.lastRunAt : existing.lastRunAt;
  const nextRunAt = enabled ? new Date((lastRunAt ? new Date(lastRunAt).getTime() : Date.now()) + intervalHours * 3600 * 1e3).toISOString() : null;
  const finalCfg = {
    enabled,
    intervalHours,
    retentionCount,
    lastRunAt,
    nextRunAt
  };
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existsRow = await db.queryOne(`SELECT key FROM system_settings WHERE key = 'backup_schedule_config'`);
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
async function runScheduledBackupIfDue(db, force = false, actorId = null, actorUsername = "system-scheduler") {
  if (process.env.ENABLE_BACKUP?.toLowerCase() === "false") return null;
  const cfg = await getBackupScheduleConfig(db);
  if (!force && !cfg.enabled) return null;
  const due = force || !cfg.lastRunAt || Date.now() - new Date(cfg.lastRunAt).getTime() >= cfg.intervalHours * 3600 * 1e3;
  if (!due) return null;
  const created = await createSnapshotFile(
    db,
    actorId,
    actorUsername,
    "AUTOMATIC_SCHEDULED",
    force ? "Scheduled backup executed immediately by Super Administrator" : "Automatic scheduled OHB-PCMS database backup",
    true
  );
  const autoRows = await db.query(
    `SELECT id, file_name FROM backup_records WHERE backup_type = 'AUTOMATIC_SCHEDULED' ORDER BY created_at DESC, id DESC`
  );
  if (autoRows.length > cfg.retentionCount) {
    const toDelete = autoRows.slice(cfg.retentionCount);
    for (const old of toDelete) {
      const safeName = path7.basename(old.file_name);
      const fullPath = path7.resolve(getBackupDir(), safeName);
      if (fs7.existsSync(fullPath)) fs7.unlinkSync(fullPath);
      await db.execute(`DELETE FROM backup_records WHERE id = $1`, [old.id]);
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const nextRunAt = cfg.enabled ? new Date(Date.now() + cfg.intervalHours * 3600 * 1e3).toISOString() : null;
  const nextCfg = { ...cfg, lastRunAt: now, nextRunAt };
  await db.execute(`UPDATE system_settings SET value_json = $1, updated_at = $2 WHERE key = 'backup_schedule_config'`, [
    JSON.stringify(nextCfg),
    now
  ]).catch(() => void 0);
  await recordAuditLog(db, {
    actorUserId: actorId,
    actorUsername,
    action: "DATABASE_AUTOMATIC_BACKUP_CREATED",
    entityType: "backup_records",
    entityId: created.id,
    afterState: { fileName: created.fileName, checksum: created.checksum, sizeBytes: created.sizeBytes }
  });
  return created;
}
async function getBackupHealth(db) {
  const lastSuccess = await db.queryOne(
    `SELECT id, backup_type, file_name, size_bytes, checksum_sha256, validation_status, created_at
     FROM backup_records
     WHERE status = 'COMPLETED'
     ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  const stats = await db.queryOne(
    `SELECT COUNT(*) AS total_count,
            SUM(CASE WHEN status <> 'COMPLETED' OR validation_status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
            SUM(CASE WHEN validation_status = 'VALIDATED' THEN 1 ELSE 0 END) AS validated_count
     FROM backup_records`
  );
  const schedule = await getBackupScheduleConfig(db);
  const migrations = await db.query(
    `SELECT version, name, applied_at FROM schema_migrations ORDER BY version`
  );
  let healthStatus = "HEALTHY";
  let healthMessage = "Database backup archive is verified and up to date.";
  if (!lastSuccess) {
    healthStatus = "CRITICAL";
    healthMessage = "No completed backup snapshot exists yet. Create a manual snapshot immediately.";
  } else {
    const safeName = path7.basename(lastSuccess.file_name);
    const existsOnDisk = fs7.existsSync(path7.resolve(getBackupDir(), safeName));
    const ageHours = (Date.now() - new Date(lastSuccess.created_at).getTime()) / 36e5;
    if (!existsOnDisk) {
      healthStatus = "CRITICAL";
      healthMessage = `Latest backup file "${safeName}" is missing from disk.`;
    } else if (lastSuccess.validation_status === "FAILED" || Number(stats?.failed_count || 0) > 0) {
      healthStatus = "WARNING";
      healthMessage = "One or more backup records failed validation or integrity checks.";
    } else if (ageHours > 168) {
      healthStatus = "WARNING";
      healthMessage = "Last successful backup is more than 7 days old.";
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
    schedule
  };
}
var backupSchedulerHandle = null;
function startScheduledBackupWorker(db) {
  if (backupSchedulerHandle) return;
  if (process.env.ENABLE_BACKUP?.toLowerCase() === "false") return;
  backupSchedulerHandle = setInterval(() => {
    void runScheduledBackupIfDue(db, false).catch((err) => {
      if (process.env.DEBUG === "true") {
        console.error("[Backup Scheduler Error]", err);
      }
    });
  }, 15 * 60 * 1e3);
  if (typeof backupSchedulerHandle.unref === "function") {
    backupSchedulerHandle.unref();
  }
}

// server/routes/systemAdmin.ts
var restoreUpload = multer2({
  storage: multer2.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});
var CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 4294967295;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  }
  return (c ^ 4294967295) >>> 0;
}
function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = zlib.deflateRawSync(entry.data);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(67324752, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(33639248, 0);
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
  eocd.writeUInt32LE(101010256, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDir, eocd]);
}
function rowsToCsv(rows) {
  if (!rows || rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}
function loadBackupSnapshotFromDisk(fileName, expectedChecksum) {
  const safeName = path8.basename(fileName);
  const fullPath = path8.resolve(getBackupDir(), safeName);
  const resolvedBackupDir = path8.resolve(getBackupDir());
  if (!fullPath.startsWith(resolvedBackupDir + path8.sep) && fullPath !== resolvedBackupDir) {
    throw new Error("Invalid backup file path.");
  }
  if (!fs8.existsSync(fullPath)) {
    throw new Error("Backup file no longer exists on disk.");
  }
  const raw = fs8.readFileSync(fullPath, "utf8");
  const actualChecksum = crypto6.createHash("sha256").update(raw).digest("hex");
  let snapshot;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    throw new Error("Corrupted backup archive: file is not valid JSON.");
  }
  return {
    safeName,
    fullPath,
    actualChecksum,
    expectedChecksum: expectedChecksum || null,
    snapshot
  };
}
function registerSystemAdminRoutes(router, db) {
  router.get("/settings-visibility", requireSuperAdmin, async (_req, res) => {
    const roles = await db.query(
      `SELECT id, code, name, description FROM roles ORDER BY id`
    );
    const rows = await db.query(
      `SELECT role_code, section_key, is_visible FROM role_settings_visibility`
    );
    const matrix = {};
    for (const r of roles) {
      matrix[r.code] = {};
      for (const s of CONFIGURABLE_SETTINGS_SECTIONS) {
        matrix[r.code][s.key] = true;
      }
    }
    for (const row of rows) {
      if (row.role_code === "SUPER_ADMIN") continue;
      if (!matrix[row.role_code]) matrix[row.role_code] = {};
      matrix[row.role_code][row.section_key] = Boolean(row.is_visible);
    }
    res.json({
      roles,
      sections: CONFIGURABLE_SETTINGS_SECTIONS,
      matrix
    });
  });
  router.put("/settings-visibility", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const { updates } = req.body ?? {};
    if (!Array.isArray(updates) || updates.length === 0) {
      res.status(400).json({ detail: "updates array is required." });
      return;
    }
    const validSectionKeys = new Set(CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key));
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let applied = 0;
    await db.transaction(async (tx) => {
      for (const item of updates) {
        const roleCode = String(item.roleCode || "").trim();
        const sectionKey = String(item.sectionKey || "").trim();
        if (!roleCode || roleCode === "SUPER_ADMIN") continue;
        if (!validSectionKeys.has(sectionKey)) continue;
        const visibleInt = item.isVisible ? 1 : 0;
        const existing = await tx.queryOne(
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
      action: "ROLE_SETTINGS_VISIBILITY_UPDATED",
      entityType: "role_settings_visibility",
      afterState: { applied, updates: updates.filter((u) => u.roleCode !== "SUPER_ADMIN") },
      req
    });
    res.json({ ok: true, applied });
  });
  router.get("/backups", requireSuperAdmin, async (_req, res) => {
    const backups = await db.query(
      `SELECT br.*, COALESCE(u.full_name, 'System Scheduler') AS triggered_by_name
       FROM backup_records br
       LEFT JOIN users u ON u.id = br.triggered_by
       ORDER BY br.created_at DESC, br.id DESC LIMIT 60`
    );
    const enriched = backups.map((b) => {
      const safeName = path8.basename(String(b.file_name || ""));
      const existsOnDisk = safeName ? fs8.existsSync(path8.resolve(getBackupDir(), safeName)) : false;
      let validationSummary = {};
      try {
        validationSummary = b.validation_summary_json ? JSON.parse(String(b.validation_summary_json)) : {};
      } catch {
        validationSummary = {};
      }
      return { ...b, existsOnDisk, validationSummary };
    });
    const health = await getBackupHealth(db);
    res.json({
      backups: enriched,
      backupEnabled: process.env.ENABLE_BACKUP?.toLowerCase() !== "false",
      dialect: db.dialect,
      health
    });
  });
  router.post("/backups/snapshot", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    if (process.env.ENABLE_BACKUP?.toLowerCase() === "false") {
      res.status(400).json({ detail: "Manual backups are disabled via ENABLE_BACKUP=false." });
      return;
    }
    const notes = String(req.body?.notes || "Complete Super Administrator system & campaign backup");
    try {
      const created = await createSnapshotFile(db, actor.id, actor.username, "COMPLETE_FULL_BACKUP", notes, false);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "DATABASE_BACKUP_CREATED",
        entityType: "backup_records",
        entityId: created.id,
        afterState: {
          fileName: created.fileName,
          checksum: created.checksum,
          sizeBytes: created.sizeBytes,
          totalRows: created.validation.totalRows
        },
        req
      });
      res.status(201).json({
        id: created.id,
        fileName: created.fileName,
        checksum: created.checksum,
        sizeBytes: created.sizeBytes,
        validation: created.validation
      });
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "Failed to create verified backup snapshot." });
    }
  });
  router.put("/backups/schedule", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const { enabled, intervalHours, retentionCount, runNow } = req.body ?? {};
    const schedule = await saveBackupScheduleConfig(
      db,
      {
        enabled: Boolean(enabled),
        intervalHours: Number(intervalHours || 24),
        retentionCount: Number(retentionCount || 15)
      },
      actor.id
    );
    let immediateBackup = null;
    if (runNow) {
      const created = await runScheduledBackupIfDue(db, true, actor.id, actor.username);
      if (created) {
        immediateBackup = { id: created.id, fileName: created.fileName, sizeBytes: created.sizeBytes };
      }
    }
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "BACKUP_SCHEDULE_UPDATED",
      entityType: "system_settings",
      afterState: { schedule, immediateBackup },
      req
    });
    res.json({ ok: true, schedule: await getBackupHealth(db).then((h) => h.schedule), immediateBackup });
  });
  router.post("/backups/:id/validate", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const backup = await db.queryOne(
      `SELECT id, file_name, checksum_sha256 FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: "Backup record not found." });
      return;
    }
    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const report = validateBackupPayload(db, loaded.snapshot, {
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum
      });
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const status = report.valid ? report.warnings.length > 0 ? "WARNINGS" : "VALIDATED" : "FAILED";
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
            warnings: report.warnings
          }),
          backup.id
        ]
      );
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "DATABASE_BACKUP_VALIDATED",
        entityType: "backup_records",
        entityId: backup.id,
        afterState: { fileName: backup.file_name, validationStatus: status, valid: report.valid, totalRows: report.totalRows },
        req
      });
      res.json({ ok: true, validationStatus: status, report });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Validation failed.";
      await db.execute(
        `UPDATE backup_records SET validation_status = 'FAILED', last_validated_at = $1, validation_summary_json = $2 WHERE id = $3`,
        [(/* @__PURE__ */ new Date()).toISOString(), JSON.stringify({ errors: [msg], warnings: [] }), backup.id]
      );
      res.status(400).json({ detail: msg });
    }
  });
  router.get("/backups/:id/preview", requireSuperAdmin, async (req, res) => {
    const backup = await db.queryOne(
      `SELECT id, file_name, checksum_sha256, created_at, backup_type FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: "Backup record not found." });
      return;
    }
    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const report = validateBackupPayload(db, loaded.snapshot, {
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum
      });
      res.json({
        backupId: backup.id,
        fileName: backup.file_name,
        backupType: backup.backup_type,
        createdAt: backup.created_at,
        checksumSha256: loaded.actualChecksum,
        report
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to load backup preview." });
    }
  });
  router.post(
    "/backups/preview-upload",
    requireSuperAdmin,
    restoreUpload.single("file"),
    async (req, res) => {
      if (!req.file) {
        res.status(400).json({ detail: "Backup JSON file is required for preview." });
        return;
      }
      const raw = req.file.buffer.toString("utf8");
      const actualChecksum = crypto6.createHash("sha256").update(raw).digest("hex");
      let snapshot;
      try {
        snapshot = JSON.parse(raw);
      } catch {
        res.status(400).json({ detail: "Uploaded file is not valid JSON." });
        return;
      }
      const report = validateBackupPayload(db, snapshot, { actualChecksum });
      res.json({
        fileName: req.file.originalname,
        sizeBytes: req.file.size,
        checksumSha256: actualChecksum,
        report
      });
    }
  );
  router.get("/backups/:id/download", requireSuperAdmin, async (req, res) => {
    const backup = await db.queryOne(
      `SELECT id, file_name FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: "Backup record not found." });
      return;
    }
    const format = String(req.query.format || "json").toLowerCase();
    const safeName = path8.basename(backup.file_name);
    const fullPath = path8.resolve(getBackupDir(), safeName);
    if (!fs8.existsSync(fullPath)) {
      res.status(404).json({ detail: "Backup file no longer exists on disk." });
      return;
    }
    if (format === "zip") {
      const jsonRaw = fs8.readFileSync(fullPath, "utf8");
      const parsed = JSON.parse(jsonRaw);
      const normalized = normalizeSnapshotPayload(parsed);
      const tableSource = normalized ? normalized.tables : parsed;
      const zipEntries = [
        { name: safeName, data: Buffer.from(jsonRaw, "utf8") }
      ];
      const csvTables = [
        "daily_reports",
        "vaccination_records",
        "vaccine_inventory",
        "surveillance_alerts",
        "security_affected_areas",
        "campaign_targets",
        "vaccination_teams",
        "social_mobilization_records",
        "zero_dose_records",
        "campaigns",
        "administrative_structure_units",
        "administrative_unit_mappings",
        "roles",
        "permissions",
        "users"
      ];
      for (const t of csvTables) {
        if (Array.isArray(tableSource[t])) {
          const csvText = rowsToCsv(tableSource[t]);
          zipEntries.push({ name: `csv/${t}.csv`, data: Buffer.from(csvText, "utf8") });
        }
      }
      const zipBuf = buildZipBuffer(zipEntries);
      const zipName = safeName.replace(/\.json$/i, ".zip");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${zipName}"`);
      res.send(zipBuf);
      return;
    }
    if (format === "db" && db.dialect === "sqlite") {
      const sqlitePath = resolveSqliteDbPath();
      if (!fs8.existsSync(sqlitePath)) {
        res.status(404).json({ detail: "Embedded SQLite database file unavailable." });
        return;
      }
      res.setHeader("Content-Type", "application/x-sqlite3");
      res.setHeader("Content-Disposition", `attachment; filename="${safeName.replace(/\.json$/i, ".db")}"`);
      res.sendFile(sqlitePath);
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.sendFile(fullPath);
  });
  router.post("/backups/:id/restore", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const { confirmationText, simulateFailure } = req.body ?? {};
    if (String(confirmationText || "").trim() !== "RESTORE_CONFIRMED") {
      res.status(400).json({ detail: 'Explicit confirmation phrase "RESTORE_CONFIRMED" is required.' });
      return;
    }
    const backup = await db.queryOne(
      `SELECT id, file_name, checksum_sha256 FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: "Backup record not found." });
      return;
    }
    try {
      const loaded = loadBackupSnapshotFromDisk(backup.file_name, backup.checksum_sha256);
      const outcome = await restoreSnapshotSafely(db, loaded.snapshot, {
        actorId: actor.id,
        actorUsername: actor.username,
        expectedChecksum: loaded.expectedChecksum,
        actualChecksum: loaded.actualChecksum,
        simulateFailure: Boolean(simulateFailure)
      });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "DATABASE_RESTORED_FROM_BACKUP",
        entityType: "backup_records",
        entityId: backup.id,
        afterState: {
          fileName: backup.file_name,
          tablesRestored: outcome.tablesRestored,
          rowsRestored: outcome.rowsRestored,
          preRestoreBackupFile: outcome.preRestoreBackupFile,
          integrityCheckOk: outcome.integrityCheckOk
        },
        req
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Restore failed." });
    }
  });
  router.post(
    "/backups/restore-upload",
    requireSuperAdmin,
    restoreUpload.single("file"),
    async (req, res) => {
      const actor = req.authUser;
      const confirmationText = String(req.body?.confirmationText || "").trim();
      if (confirmationText !== "RESTORE_CONFIRMED") {
        res.status(400).json({ detail: 'Explicit confirmation phrase "RESTORE_CONFIRMED" is required.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ detail: "Backup JSON file is required." });
        return;
      }
      const raw = req.file.buffer.toString("utf8");
      const actualChecksum = crypto6.createHash("sha256").update(raw).digest("hex");
      let snapshot;
      try {
        snapshot = JSON.parse(raw);
      } catch {
        res.status(400).json({ detail: "Uploaded file is not valid JSON." });
        return;
      }
      try {
        const outcome = await restoreSnapshotSafely(db, snapshot, {
          actorId: actor.id,
          actorUsername: actor.username,
          actualChecksum
        });
        await recordAuditLog(db, {
          actorUserId: actor.id,
          actorUsername: actor.username,
          action: "DATABASE_RESTORED_FROM_UPLOAD",
          entityType: "backup_records",
          afterState: {
            uploadedFilename: req.file.originalname,
            tablesRestored: outcome.tablesRestored,
            rowsRestored: outcome.rowsRestored,
            preRestoreBackupFile: outcome.preRestoreBackupFile,
            integrityCheckOk: outcome.integrityCheckOk
          },
          req
        });
        res.json({ ok: true, ...outcome });
      } catch (err) {
        res.status(400).json({ detail: err instanceof Error ? err.message : "Backup restore failed." });
      }
    }
  );
  router.delete("/backups/:id", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const backupId = Number(req.params.id);
    const confirmBody = req.body ?? {};
    if (confirmBody.confirm !== true && String(confirmBody.confirmationText || "").trim() !== "DELETE_BACKUP_CONFIRMED") {
      res.status(400).json({ detail: "Explicit confirmation is required to delete a backup snapshot." });
      return;
    }
    const backup = await db.queryOne(
      `SELECT id, file_name, backup_type, size_bytes FROM backup_records WHERE id = $1`,
      [backupId]
    );
    if (!backup) {
      res.status(404).json({ detail: "Backup record not found." });
      return;
    }
    const safeName = path8.basename(backup.file_name);
    const backupDir = path8.resolve(getBackupDir());
    const fullPath = path8.resolve(backupDir, safeName);
    if ((fullPath.startsWith(backupDir + path8.sep) || fullPath === backupDir) && fs8.existsSync(fullPath)) {
      fs8.unlinkSync(fullPath);
    }
    const pairedDbPath = path8.resolve(backupDir, safeName.replace(/\.json$/i, ".db"));
    if (pairedDbPath !== fullPath && pairedDbPath.startsWith(backupDir + path8.sep) && fs8.existsSync(pairedDbPath)) {
      fs8.unlinkSync(pairedDbPath);
    }
    await db.execute(`DELETE FROM backup_records WHERE id = $1`, [backupId]);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "DATABASE_BACKUP_DELETED",
      entityType: "backup_records",
      entityId: backupId,
      beforeState: backup,
      req
    });
    res.json({ ok: true, deletedId: backupId, fileName: safeName });
  });
  router.post("/data-reset", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const { confirmationText, campaignId } = req.body ?? {};
    if (String(confirmationText || "").trim() !== "RESET SUBMITTED DATA") {
      res.status(400).json({ detail: 'Explicit confirmation phrase "RESET SUBMITTED DATA" is required.' });
      return;
    }
    const targetCampaignId = campaignId ? Number(campaignId) : null;
    if (targetCampaignId) {
      const cExists = await db.queryOne(`SELECT id FROM campaigns WHERE id = $1`, [targetCampaignId]);
      if (!cExists) {
        res.status(404).json({ detail: "Specified campaign not found." });
        return;
      }
    }
    const safetyBackup = await createSnapshotFile(
      db,
      actor.id,
      actor.username,
      "PRE_RESET_SAFETY",
      `Automatic safety backup before submitted data reset (${targetCampaignId ? `campaignId=${targetCampaignId}` : "ALL"})`
    );
    const deletedCounts = {};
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
        deletedCounts.import_batches = (await tx.execute(`DELETE FROM import_batches WHERE campaign_id = $1 AND import_type <> 'BASELINE_MASTER_SEED'`, [targetCampaignId])).rowCount;
        deletedCounts.security_areas_reset = (await tx.execute(
          `UPDATE security_affected_areas SET accessibility_status = 'UNDER_ASSESSMENT', unreached_population = 0, responsible_officer_id = NULL, responsible_officer_name = NULL WHERE campaign_id = $1`,
          [targetCampaignId]
        )).rowCount;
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
        deletedCounts.import_batches = (await tx.execute(`DELETE FROM import_batches WHERE import_type <> 'BASELINE_MASTER_SEED'`)).rowCount;
        deletedCounts.security_areas_reset = (await tx.execute(
          `UPDATE security_affected_areas SET accessibility_status = 'UNDER_ASSESSMENT', unreached_population = 0, responsible_officer_id = NULL, responsible_officer_name = NULL`
        )).rowCount;
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SUBMITTED_CAMPAIGN_DATA_RESET",
      entityType: "campaigns",
      entityId: targetCampaignId,
      afterState: {
        scope: targetCampaignId ? `campaign:${targetCampaignId}` : "ALL_OPERATIONAL",
        safetyBackupFile: safetyBackup.fileName,
        deletedCounts,
        retained: ["users", "roles", "geography", "campaigns", "campaign_years", "campaign_rounds", "campaign_targets", "branding_settings", "system_settings", "smtp_configurations"]
      },
      req
    });
    res.json({
      ok: true,
      safetyBackupFile: safetyBackup.fileName,
      deletedCounts
    });
  });
}

// server/routes/modules.ts
function createZeroDoseRouter(db) {
  const router = express6.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("zeroDose"));
  router.get("/", requirePermission("zero_dose:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
    const zeroDose = await db.query(
      `SELECT zd.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, cd.day_number
       FROM zero_dose_records zd
       JOIN woredas w ON w.id = zd.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = zd.campaign_day_id
       WHERE zd.campaign_id = $1 AND ${scope.sql}
       ORDER BY COALESCE(cd.day_number, 0) DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );
    const underVaccinated = await db.query(
      `SELECT uv.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, cd.day_number
       FROM under_vaccinated_records uv
       JOIN woredas w ON w.id = uv.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = uv.campaign_day_id
       WHERE uv.campaign_id = $1 AND ${scope.sql}
       ORDER BY COALESCE(cd.day_number, 0) DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );
    res.json({ zeroDose, underVaccinated });
  });
  router.post("/", requirePermission("zero_dose:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      recordType,
      campaignId,
      campaignDayId,
      woredaId,
      settlementId,
      identifiedCount,
      linkedCount,
      vaccinatedCount,
      uniqueChildCode,
      followUpNotes
    } = req.body ?? {};
    if (!campaignId || !woredaId || !["ZERO_DOSE", "UNDER_VACCINATED"].includes(String(recordType))) {
      res.status(400).json({ detail: "recordType (ZERO_DOSE | UNDER_VACCINATED), campaignId, and woredaId are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const table = recordType === "ZERO_DOSE" ? "zero_dose_records" : "under_vaccinated_records";
    const cleanCode = uniqueChildCode ? String(uniqueChildCode).trim() : null;
    if (cleanCode) {
      const duplicateChild = await db.queryOne(
        `SELECT id FROM ${table} WHERE campaign_id = $1 AND LOWER(unique_child_code) = LOWER($2)`,
        [Number(campaignId), cleanCode]
      );
      if (duplicateChild) {
        res.status(409).json({
          detail: `Child registry code "${cleanCode}" is already recorded in this campaign. Update the existing follow-up record instead of double-counting.`,
          existingId: duplicateChild.id
        });
        return;
      }
    }
    const id = await db.insertReturningId(
      `INSERT INTO ${table} (
        campaign_id, campaign_day_id, woreda_id, settlement_id,
        identified_count, linked_count, vaccinated_count, unique_child_code,
        dedup_verified, follow_up_notes, recorded_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        settlementId ? Number(settlementId) : null,
        Math.max(0, Number(identifiedCount || 0)),
        Math.max(0, Number(linkedCount || 0)),
        Math.max(0, Number(vaccinatedCount || 0)),
        cleanCode,
        followUpNotes || null,
        actor.id
      ]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: `${recordType}_CREATED`,
      entityType: table,
      entityId: id,
      afterState: req.body,
      req
    });
    res.status(201).json({ id });
  });
  return router;
}
function createTeamsAndSocMobRouter(db) {
  const router = express6.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("teamsAndSocMob"));
  router.get("/teams", requirePermission("teams:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;
    const params = [campaignId];
    let idx = 2;
    let where = "vt.campaign_id = $1";
    if (campaignDayId) {
      where += ` AND vt.campaign_day_id = $${idx++}`;
      params.push(campaignDayId);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const rows = await db.query(
      `SELECT vt.*, w.name AS woreda_name, z.name AS zone_name, cd.day_number, cd.day_label,
              CASE WHEN vt.teams_expected_to_report > vt.teams_reported THEN vt.teams_expected_to_report - vt.teams_reported ELSE 0 END AS missing_reports
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, z.name, w.name`,
      [...params, ...scope.params]
    );
    res.json({ teams: rows });
  });
  router.post("/teams", requirePermission("teams:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      teamsDeployed,
      teamsExpectedToReport,
      teamsReported,
      geographicalAssignmentNote,
      performanceNotes
    } = req.body ?? {};
    if (!campaignId || !campaignDayId || !woredaId) {
      res.status(400).json({ detail: "campaignId, campaignDayId, and woredaId are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existing = await db.queryOne(
      `SELECT id FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
      [Number(campaignId), Number(campaignDayId), Number(woredaId)]
    );
    let id;
    if (existing) {
      await db.execute(
        `UPDATE vaccination_teams SET
          teams_deployed = $1, teams_expected_to_report = $2, teams_reported = $3,
          geographical_assignment_note = $4, performance_notes = $5, updated_at = $6
         WHERE id = $7`,
        [
          Math.max(0, Number(teamsDeployed || 0)),
          Math.max(0, Number(teamsExpectedToReport || 0)),
          Math.max(0, Number(teamsReported || 0)),
          geographicalAssignmentNote || null,
          performanceNotes || null,
          now,
          existing.id
        ]
      );
      id = existing.id;
    } else {
      id = await db.insertReturningId(
        `INSERT INTO vaccination_teams (
          campaign_id, campaign_day_id, woreda_id, teams_deployed,
          teams_expected_to_report, teams_reported, geographical_assignment_note, performance_notes, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          Number(campaignId),
          Number(campaignDayId),
          Number(woredaId),
          Math.max(0, Number(teamsDeployed || 0)),
          Math.max(0, Number(teamsExpectedToReport || 0)),
          Math.max(0, Number(teamsReported || 0)),
          geographicalAssignmentNote || null,
          performanceNotes || null,
          now
        ]
      );
    }
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "VACCINATION_TEAMS_UPSERTED",
      entityType: "vaccination_teams",
      entityId: id,
      afterState: req.body,
      req
    });
    res.json({ id });
  });
  router.get("/social-mobilization", requirePermission("socmob:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
    const daily = await db.query(
      `SELECT sm.*, w.name AS woreda_name, z.name AS zone_name, cd.day_number, cd.day_label
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_days cd ON cd.id = sm.campaign_day_id
       WHERE sm.campaign_id = $1 AND ${scope.sql}
       ORDER BY cd.day_number DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );
    const cumulative = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              COALESCE(SUM(sm.households_visited), 0) AS total_households_visited,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS total_group_discussions,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS total_home_ipc
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sm.campaign_id = $1 AND ${scope.sql}
       GROUP BY w.id, w.name, z.name
       ORDER BY z.name, w.name`,
      [campaignId, ...scope.params]
    );
    res.json({ daily, cumulative });
  });
  router.post("/social-mobilization", requirePermission("socmob:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      householdsVisited,
      caregiversGroupDiscussions,
      caregiversHomeIpc
    } = req.body ?? {};
    if (!campaignId || !campaignDayId || !woredaId) {
      res.status(400).json({ detail: "campaignId, campaignDayId, and woredaId are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existing = await db.queryOne(
      `SELECT id FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
      [Number(campaignId), Number(campaignDayId), Number(woredaId)]
    );
    let id;
    if (existing) {
      await db.execute(
        `UPDATE social_mobilization_records SET
          households_visited = $1, caregivers_group_discussions = $2, caregivers_home_ipc = $3, updated_at = $4
         WHERE id = $5`,
        [
          Math.max(0, Number(householdsVisited || 0)),
          Math.max(0, Number(caregiversGroupDiscussions || 0)),
          Math.max(0, Number(caregiversHomeIpc || 0)),
          now,
          existing.id
        ]
      );
      id = existing.id;
    } else {
      id = await db.insertReturningId(
        `INSERT INTO social_mobilization_records (
          campaign_id, campaign_day_id, woreda_id, households_visited,
          caregivers_group_discussions, caregivers_home_ipc, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          Number(campaignId),
          Number(campaignDayId),
          Number(woredaId),
          Math.max(0, Number(householdsVisited || 0)),
          Math.max(0, Number(caregiversGroupDiscussions || 0)),
          Math.max(0, Number(caregiversHomeIpc || 0)),
          now
        ]
      );
    }
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SOCMOB_UPSERTED",
      entityType: "social_mobilization_records",
      entityId: id,
      afterState: req.body,
      req
    });
    res.json({ id });
  });
  return router;
}
function createAdminRouter(db) {
  const router = express6.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  registerCommandCenterRoutes(router, db);
  registerSystemAdminRoutes(router, db);
  router.get("/notifications", async (req, res) => {
    const user = req.authUser;
    const notifications = await db.query(
      `SELECT * FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.id]
    );
    res.json({ notifications });
  });
  router.post("/notifications/:id/read", async (req, res) => {
    const user = req.authUser;
    await db.execute(
      `UPDATE notifications SET is_read = 1, read_at = $1 WHERE id = $2 AND recipient_user_id = $3`,
      [(/* @__PURE__ */ new Date()).toISOString(), Number(req.params.id), user.id]
    );
    res.json({ ok: true });
  });
  router.get("/audit-logs", requireSettingVisible("auditNotifications"), requirePermission("audit:read"), async (req, res) => {
    const actionFilter = req.query.action ? String(req.query.action) : null;
    const logs = actionFilter ? await db.query(`SELECT * FROM audit_logs WHERE action = $1 ORDER BY created_at DESC LIMIT 200`, [actionFilter]) : await db.query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`);
    res.json({ logs });
  });
  router.get("/settings", requireSettingVisible("campaignSettings"), requirePermission("campaign:read"), async (_req, res) => {
    const settings = await db.query(`SELECT * FROM system_settings ORDER BY key`);
    res.json({ settings });
  });
  router.put("/settings", requireSettingVisible("campaignSettings"), requirePermission("settings:manage"), async (req, res) => {
    const actor = req.authUser;
    const { updates } = req.body ?? {};
    if (!Array.isArray(updates)) {
      res.status(400).json({ detail: "updates array is required." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      for (const u of updates) {
        const key = String(u?.key || "").trim();
        if (!key || !/^[a-zA-Z0-9_.:-]+$/.test(key)) continue;
        const valJson = JSON.stringify(u.value ?? null);
        const existing = await tx.queryOne(
          `SELECT key FROM system_settings WHERE key = $1`,
          [key]
        );
        if (existing) {
          await tx.execute(
            `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = $4`,
            [valJson, actor.id, now, key]
          );
        } else {
          await tx.execute(
            `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [key, valJson, u?.description ? String(u.description) : "Administrator configured setting", actor.id, now]
          );
        }
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SYSTEM_SETTINGS_UPDATED",
      entityType: "system_settings",
      afterState: updates,
      req
    });
    res.json({ ok: true });
  });
  return router;
}

// server/routes/branding.ts
import fs9 from "node:fs";
import path9 from "node:path";
import express7 from "express";
import multer3 from "multer";
var upload2 = multer3({
  storage: multer3.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});
function isValidSlot(val) {
  return BRANDING_ASSET_SLOTS.includes(val);
}
function createBrandingRouter(db) {
  const router = express7.Router();
  const requireAuth = createAuthMiddleware(db);
  router.get("/active", async (_req, res) => {
    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  });
  router.get("/manifest.webmanifest", async (_req, res) => {
    const bundle = await getActiveBrandingBundle(db);
    const icons = [];
    if (bundle.assets.favicon_png) {
      icons.push({
        src: bundle.assets.favicon_png.url,
        sizes: "192x192",
        type: bundle.assets.favicon_png.mimeType
      });
    }
    if (bundle.assets.apple_touch_icon) {
      icons.push({
        src: bundle.assets.apple_touch_icon.url,
        sizes: "512x512",
        type: bundle.assets.apple_touch_icon.mimeType
      });
    }
    if (icons.length === 0) {
      icons.push({
        src: "/assets/ohb-logo.svg",
        sizes: "any",
        type: "image/svg+xml"
      });
    }
    res.type("application/manifest+json").json({
      name: bundle.settings.fullName,
      short_name: bundle.settings.shortName,
      description: bundle.settings.tagline,
      start_url: "/",
      display: "standalone",
      background_color: bundle.settings.dashboardBg,
      theme_color: bundle.settings.secondaryColor,
      icons
    });
  });
  router.get("/assets/:slot", async (req, res) => {
    const rawSlot = String(req.params.slot || "").trim();
    if (!isValidSlot(rawSlot)) {
      res.status(404).json({ detail: "Unknown branding asset slot." });
      return;
    }
    const row = await db.queryOne(`SELECT stored_filename, relative_path, mime_type, checksum_sha256 FROM branding_assets WHERE asset_slot = $1 AND is_active = 1`, [
      rawSlot
    ]);
    if (!row) {
      res.status(404).json({ detail: "No custom asset configured for this slot." });
      return;
    }
    const safePath = resolveSafeBrandingAssetPath(row.relative_path || row.stored_filename);
    if (!safePath || !fs9.existsSync(safePath)) {
      res.status(404).json({ detail: "Branding asset file missing on disk." });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", row.mime_type);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("ETag", `"${row.checksum_sha256.slice(0, 16)}"`);
    res.sendFile(safePath);
  });
  async function saveBrandingFields(actorId, actorUsername, body, publish, req) {
    const prevRow = await db.queryOne(`SELECT * FROM branding_settings WHERE id = 1`);
    const prev = mapBrandingRow(prevRow);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (!prevRow) {
      await db.execute(
        `INSERT INTO branding_settings (id, system_name, full_name, short_name, organization_name)
         VALUES (1, $1, $2, $3, $4)`,
        [OFFICIAL_OHB_BRANDING.systemName, OFFICIAL_OHB_BRANDING.fullName, OFFICIAL_OHB_BRANDING.shortName, OFFICIAL_OHB_BRANDING.organizationName]
      );
    }
    const next = {
      systemName: sanitizeText(body.systemName, prev.systemName, 80) || OFFICIAL_OHB_BRANDING.systemName,
      fullName: sanitizeText(body.fullName, prev.fullName, 160) || OFFICIAL_OHB_BRANDING.fullName,
      shortName: sanitizeText(body.shortName, prev.shortName, 40) || OFFICIAL_OHB_BRANDING.shortName,
      organizationName: sanitizeText(body.organizationName, prev.organizationName, 120) || OFFICIAL_OHB_BRANDING.organizationName,
      tagline: sanitizeText(body.tagline, prev.tagline, 160) || OFFICIAL_OHB_BRANDING.tagline,
      footerText: sanitizeText(body.footerText, prev.footerText, 180) || OFFICIAL_OHB_BRANDING.footerText,
      contactInfo: sanitizeText(body.contactInfo, prev.contactInfo, 200),
      copyrightText: sanitizeText(body.copyrightText, prev.copyrightText, 120),
      loginWelcomeHeading: sanitizeText(body.loginWelcomeHeading, prev.loginWelcomeHeading, 120) || OFFICIAL_OHB_BRANDING.loginWelcomeHeading,
      loginSubtitle: sanitizeText(body.loginSubtitle, prev.loginSubtitle, 180) || OFFICIAL_OHB_BRANDING.loginSubtitle,
      loginDescription: sanitizeText(body.loginDescription, prev.loginDescription, 400),
      loginFooterText: sanitizeText(body.loginFooterText, prev.loginFooterText, 180) || OFFICIAL_OHB_BRANDING.loginFooterText,
      loginAnnouncement: sanitizeText(body.loginAnnouncement, prev.loginAnnouncement, 300),
      primaryColor: sanitizeHexColor(body.primaryColor, prev.primaryColor),
      secondaryColor: sanitizeHexColor(body.secondaryColor, prev.secondaryColor),
      accentColor: sanitizeHexColor(body.accentColor, prev.accentColor),
      sidebarBg: sanitizeHexColor(body.sidebarBg, prev.sidebarBg),
      headerBg: sanitizeHexColor(body.headerBg, prev.headerBg),
      buttonBg: sanitizeHexColor(body.buttonBg, prev.buttonBg),
      buttonTextColor: sanitizeHexColor(body.buttonTextColor, prev.buttonTextColor),
      dashboardBg: sanitizeHexColor(body.dashboardBg, prev.dashboardBg),
      cardBg: sanitizeHexColor(body.cardBg, prev.cardBg),
      cardBorderColor: sanitizeHexColor(body.cardBorderColor, prev.cardBorderColor),
      textPrimary: sanitizeHexColor(body.textPrimary, prev.textPrimary),
      textSecondary: sanitizeHexColor(body.textSecondary, prev.textSecondary),
      footerBg: sanitizeHexColor(body.footerBg, prev.footerBg),
      footerTextColor: sanitizeHexColor(body.footerTextColor, prev.footerTextColor),
      borderRadiusPx: Math.min(24, Math.max(0, Number(body.borderRadiusPx ?? prev.borderRadiusPx) || 0)),
      headingFont: sanitizeText(body.headingFont, prev.headingFont, 80) || OFFICIAL_OHB_BRANDING.headingFont,
      bodyFont: sanitizeText(body.bodyFont, prev.bodyFont, 80) || OFFICIAL_OHB_BRANDING.bodyFont,
      logoMaxHeightPx: Math.min(120, Math.max(20, Number(body.logoMaxHeightPx ?? prev.logoMaxHeightPx) || 40)),
      showFooterBranding: body.showFooterBranding == null ? prev.showFooterBranding : Boolean(body.showFooterBranding),
      headerStyle: ["light", "tinted", "bordered"].includes(String(body.headerStyle)) ? String(body.headerStyle) : prev.headerStyle,
      sidebarStyle: ["light", "tinted", "bordered"].includes(String(body.sidebarStyle)) ? String(body.sidebarStyle) : prev.sidebarStyle,
      buttonStyle: ["solid", "rounded", "sharp"].includes(String(body.buttonStyle)) ? String(body.buttonStyle) : prev.buttonStyle,
      cardStyle: ["bordered", "elevated", "flat"].includes(String(body.cardStyle)) ? String(body.cardStyle) : prev.cardStyle
    };
    await db.execute(
      `UPDATE branding_settings SET
        system_name = $1, full_name = $2, short_name = $3, organization_name = $4,
        tagline = $5, footer_text = $6, contact_info = $7, copyright_text = $8,
        login_welcome_heading = $9, login_subtitle = $10, login_description = $11,
        login_footer_text = $12, login_announcement = $13,
        primary_color = $14, secondary_color = $15, accent_color = $16,
        sidebar_bg = $17, header_bg = $18, button_bg = $19, button_text_color = $20,
        dashboard_bg = $21, card_bg = $22, card_border_color = $23,
        text_primary = $24, text_secondary = $25, footer_bg = $26, footer_text_color = $27,
        border_radius_px = $28, heading_font = $29, body_font = $30,
        logo_max_height_px = $31, show_footer_branding = $32,
        header_style = $33, sidebar_style = $34, button_style = $35, card_style = $36,
        updated_by = $37,
        published_at = COALESCE($38, published_at),
        updated_at = $39
       WHERE id = 1`,
      [
        next.systemName,
        next.fullName,
        next.shortName,
        next.organizationName,
        next.tagline,
        next.footerText,
        next.contactInfo,
        next.copyrightText,
        next.loginWelcomeHeading,
        next.loginSubtitle,
        next.loginDescription,
        next.loginFooterText,
        next.loginAnnouncement,
        next.primaryColor,
        next.secondaryColor,
        next.accentColor,
        next.sidebarBg,
        next.headerBg,
        next.buttonBg,
        next.buttonTextColor,
        next.dashboardBg,
        next.cardBg,
        next.cardBorderColor,
        next.textPrimary,
        next.textSecondary,
        next.footerBg,
        next.footerTextColor,
        next.borderRadiusPx,
        next.headingFont,
        next.bodyFont,
        next.logoMaxHeightPx,
        next.showFooterBranding ? 1 : 0,
        next.headerStyle,
        next.sidebarStyle,
        next.buttonStyle,
        next.cardStyle,
        actorId,
        publish ? now : null,
        now
      ]
    );
    const nextPreloader = body.preloader && typeof body.preloader === "object" ? await savePreloaderConfig(db, actorId, body.preloader) : await getPreloaderConfig(db);
    const actionName = publish ? "PUBLISHED" : "SETTINGS_SAVED";
    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ($1, $2, $3, $4, $5)`,
      [actionName, JSON.stringify(prev), JSON.stringify({ ...next, preloader: nextPreloader }), actorId, actorUsername]
    );
    await recordAuditLog(db, {
      actorUserId: actorId,
      actorUsername,
      action: publish ? "BRANDING_PUBLISHED" : "BRANDING_SETTINGS_UPDATED",
      entityType: "branding_settings",
      entityId: 1,
      beforeState: prev,
      afterState: { ...next, preloader: nextPreloader },
      req
    });
    return getActiveBrandingBundle(db);
  }
  router.put("/settings", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const bundle = await saveBrandingFields(actor.id, actor.username, req.body ?? {}, false, req);
    res.json(bundle);
  });
  router.post("/publish", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const bundle = await saveBrandingFields(actor.id, actor.username, req.body ?? {}, true, req);
    res.json(bundle);
  });
  router.put("/preloader", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const prevPreloader = await getPreloaderConfig(db);
    const nextPreloader = await savePreloaderConfig(db, actor.id, req.body ?? {});
    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('PRELOADER_UPDATED', $1, $2, $3, $4)`,
      [JSON.stringify(prevPreloader), JSON.stringify(nextPreloader), actor.id, actor.username]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "PRELOADER_SETTINGS_UPDATED",
      entityType: "system_settings",
      beforeState: prevPreloader,
      afterState: nextPreloader,
      req
    });
    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  });
  router.post("/preloader/reset", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const prevPreloader = await getPreloaderConfig(db);
    const nextPreloader = await savePreloaderConfig(db, actor.id, OFFICIAL_OHB_PRELOADER_CONFIG);
    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('PRELOADER_RESET', $1, $2, $3, $4)`,
      [JSON.stringify(prevPreloader), JSON.stringify(nextPreloader), actor.id, actor.username]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "PRELOADER_RESTORED_DEFAULT",
      entityType: "system_settings",
      beforeState: prevPreloader,
      afterState: nextPreloader,
      req
    });
    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  });
  router.post(
    "/assets/:slot",
    requireAuth,
    requireSuperAdmin,
    upload2.single("file"),
    async (req, res) => {
      const actor = req.authUser;
      const rawSlot = String(req.params.slot || "").trim();
      if (!isValidSlot(rawSlot)) {
        res.status(400).json({ detail: `Invalid asset slot "${rawSlot}".` });
        return;
      }
      if (!req.file) {
        res.status(400).json({ detail: "Image or favicon file is required." });
        return;
      }
      const validated = validateAndSanitizeImageUpload(req.file.buffer, req.file.originalname, rawSlot);
      if (!validated.ok) {
        res.status(400).json({ detail: validated.error });
        return;
      }
      const dir = getBrandingUploadDir();
      const checksum = sha256Buffer(validated.buffer);
      const storedFilename = `${rawSlot}_${checksum.slice(0, 12)}${validated.ext}`;
      const diskPath = path9.resolve(dir, storedFilename);
      if (!diskPath.startsWith(dir + path9.sep)) {
        res.status(400).json({ detail: "Invalid destination path." });
        return;
      }
      const prevAsset = await db.queryOne(
        `SELECT stored_filename, relative_path, original_filename FROM branding_assets WHERE asset_slot = $1`,
        [rawSlot]
      );
      fs9.writeFileSync(diskPath, validated.buffer);
      if (prevAsset && prevAsset.stored_filename !== storedFilename) {
        const oldPath = resolveSafeBrandingAssetPath(prevAsset.relative_path || prevAsset.stored_filename);
        if (oldPath && fs9.existsSync(oldPath)) {
          fs9.unlinkSync(oldPath);
        }
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      if (prevAsset) {
        await db.execute(
          `UPDATE branding_assets SET
            original_filename = $1, stored_filename = $2, relative_path = $3, mime_type = $4,
            file_size_bytes = $5, width_px = $6, height_px = $7, checksum_sha256 = $8,
            is_active = 1, uploaded_by = $9, updated_at = $10
           WHERE asset_slot = $11`,
          [
            req.file.originalname.slice(0, 180),
            storedFilename,
            storedFilename,
            validated.mimeType,
            validated.buffer.length,
            validated.widthPx,
            validated.heightPx,
            checksum,
            actor.id,
            now,
            rawSlot
          ]
        );
      } else {
        await db.execute(
          `INSERT INTO branding_assets (
            asset_slot, original_filename, stored_filename, relative_path, mime_type,
            file_size_bytes, width_px, height_px, checksum_sha256, is_active, uploaded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11)`,
          [
            rawSlot,
            req.file.originalname.slice(0, 180),
            storedFilename,
            storedFilename,
            validated.mimeType,
            validated.buffer.length,
            validated.widthPx,
            validated.heightPx,
            checksum,
            actor.id,
            now
          ]
        );
      }
      await db.execute(
        `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
         VALUES ('ASSET_UPLOADED', $1, $2, $3, $4)`,
        [
          prevAsset ? JSON.stringify(prevAsset) : null,
          JSON.stringify({ slot: rawSlot, filename: req.file.originalname, mimeType: validated.mimeType, sizeBytes: validated.buffer.length }),
          actor.id,
          actor.username
        ]
      );
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "BRANDING_ASSET_UPLOADED",
        entityType: "branding_assets",
        afterState: { slot: rawSlot, filename: req.file.originalname, mimeType: validated.mimeType, sizeBytes: validated.buffer.length },
        req
      });
      const bundle = await getActiveBrandingBundle(db);
      res.status(201).json(bundle);
    }
  );
  router.delete("/assets/:slot", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const rawSlot = String(req.params.slot || "").trim();
    if (!isValidSlot(rawSlot)) {
      res.status(400).json({ detail: `Invalid asset slot "${rawSlot}".` });
      return;
    }
    const prevAsset = await db.queryOne(
      `SELECT id, stored_filename, relative_path, original_filename FROM branding_assets WHERE asset_slot = $1`,
      [rawSlot]
    );
    if (prevAsset) {
      const diskPath = resolveSafeBrandingAssetPath(prevAsset.relative_path || prevAsset.stored_filename);
      if (diskPath && fs9.existsSync(diskPath)) {
        fs9.unlinkSync(diskPath);
      }
      await db.execute(`DELETE FROM branding_assets WHERE asset_slot = $1`, [rawSlot]);
      await db.execute(
        `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
         VALUES ('ASSET_DELETED', $1, $2, $3, $4)`,
        [JSON.stringify(prevAsset), JSON.stringify({ slot: rawSlot, restoredDefault: true }), actor.id, actor.username]
      );
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "BRANDING_ASSET_DELETED",
        entityType: "branding_assets",
        entityId: prevAsset.id,
        beforeState: prevAsset,
        req
      });
    }
    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  });
  router.post("/restore-default", requireAuth, requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const resetAssets = req.body?.resetAssets !== false;
    const prevRow = await db.queryOne(`SELECT * FROM branding_settings WHERE id = 1`);
    const prev = mapBrandingRow(prevRow);
    if (resetAssets) {
      const assets = await db.query(
        `SELECT stored_filename, relative_path FROM branding_assets`
      );
      for (const a of assets) {
        const diskPath = resolveSafeBrandingAssetPath(a.relative_path || a.stored_filename);
        if (diskPath && fs9.existsSync(diskPath)) {
          fs9.unlinkSync(diskPath);
        }
      }
      await db.execute(`DELETE FROM branding_assets`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE branding_settings SET
        system_name = $1, full_name = $2, short_name = $3, organization_name = $4,
        tagline = $5, footer_text = $6, contact_info = $7, copyright_text = $8,
        login_welcome_heading = $9, login_subtitle = $10, login_description = $11,
        login_footer_text = $12, login_announcement = $13,
        primary_color = $14, secondary_color = $15, accent_color = $16,
        sidebar_bg = $17, header_bg = $18, button_bg = $19, button_text_color = $20,
        dashboard_bg = $21, card_bg = $22, card_border_color = $23,
        text_primary = $24, text_secondary = $25, footer_bg = $26, footer_text_color = $27,
        border_radius_px = $28, heading_font = $29, body_font = $30,
        logo_max_height_px = $31, show_footer_branding = 1,
        header_style = $32, sidebar_style = $33, button_style = $34, card_style = $35,
        updated_by = $36, published_at = $37, updated_at = $38
       WHERE id = 1`,
      [
        OFFICIAL_OHB_BRANDING.systemName,
        OFFICIAL_OHB_BRANDING.fullName,
        OFFICIAL_OHB_BRANDING.shortName,
        OFFICIAL_OHB_BRANDING.organizationName,
        OFFICIAL_OHB_BRANDING.tagline,
        OFFICIAL_OHB_BRANDING.footerText,
        OFFICIAL_OHB_BRANDING.contactInfo,
        OFFICIAL_OHB_BRANDING.copyrightText,
        OFFICIAL_OHB_BRANDING.loginWelcomeHeading,
        OFFICIAL_OHB_BRANDING.loginSubtitle,
        OFFICIAL_OHB_BRANDING.loginDescription,
        OFFICIAL_OHB_BRANDING.loginFooterText,
        OFFICIAL_OHB_BRANDING.loginAnnouncement,
        OFFICIAL_OHB_BRANDING.primaryColor,
        OFFICIAL_OHB_BRANDING.secondaryColor,
        OFFICIAL_OHB_BRANDING.accentColor,
        OFFICIAL_OHB_BRANDING.sidebarBg,
        OFFICIAL_OHB_BRANDING.headerBg,
        OFFICIAL_OHB_BRANDING.buttonBg,
        OFFICIAL_OHB_BRANDING.buttonTextColor,
        OFFICIAL_OHB_BRANDING.dashboardBg,
        OFFICIAL_OHB_BRANDING.cardBg,
        OFFICIAL_OHB_BRANDING.cardBorderColor,
        OFFICIAL_OHB_BRANDING.textPrimary,
        OFFICIAL_OHB_BRANDING.textSecondary,
        OFFICIAL_OHB_BRANDING.footerBg,
        OFFICIAL_OHB_BRANDING.footerTextColor,
        OFFICIAL_OHB_BRANDING.borderRadiusPx,
        OFFICIAL_OHB_BRANDING.headingFont,
        OFFICIAL_OHB_BRANDING.bodyFont,
        OFFICIAL_OHB_BRANDING.logoMaxHeightPx,
        OFFICIAL_OHB_BRANDING.headerStyle,
        OFFICIAL_OHB_BRANDING.sidebarStyle,
        OFFICIAL_OHB_BRANDING.buttonStyle,
        OFFICIAL_OHB_BRANDING.cardStyle,
        actor.id,
        now,
        now
      ]
    );
    if (req.body?.resetPreloader !== false) {
      await savePreloaderConfig(db, actor.id, OFFICIAL_OHB_PRELOADER_CONFIG);
    }
    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('RESTORED_DEFAULT', $1, $2, $3, $4)`,
      [JSON.stringify(prev), JSON.stringify({ ...OFFICIAL_OHB_BRANDING, resetAssets }), actor.id, actor.username]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "BRANDING_RESTORED_OFFICIAL_DEFAULT",
      entityType: "branding_settings",
      entityId: 1,
      beforeState: prev,
      afterState: { resetAssets },
      req
    });
    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  });
  router.get("/history", requireAuth, requireSuperAdmin, async (_req, res) => {
    const history = await db.query(
      `SELECT id, action, actor_username, created_at FROM branding_history ORDER BY id DESC LIMIT 50`
    );
    res.json({ history });
  });
  return router;
}

// server/routes/excelSync.ts
import fs11 from "node:fs";
import express8 from "express";
import multer4 from "multer";

// server/services/excelSyncDatasets.ts
import ExcelJS3 from "exceljs";
import * as XLSX from "xlsx";
var FORBIDDEN_PROTO_KEYS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype"]);
function safeKey(raw) {
  const clean = String(raw || "").trim();
  if (!clean || FORBIDDEN_PROTO_KEYS.has(clean)) return "";
  return clean;
}
function normalizeHeaderToken(input) {
  return String(input || "").trim().toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}
var CORE_GEO_FIELDS = [
  {
    key: "region",
    label: "Region",
    required: false,
    type: "text",
    aliases: ["region", "region_name", "reg", "killil"],
    positionalFallback: "column_B",
    sampleValue: "Oromia",
    description: "Administrative Region name (defaults to Oromia when omitted)"
  },
  {
    key: "zone",
    label: "Zone",
    required: true,
    type: "text",
    aliases: ["zone", "zone_name", "zonal_name", "sub_region", "subregion"],
    positionalFallback: "column_C",
    sampleValue: "Arsi Zone",
    description: "Administrative Zone name (required)"
  },
  {
    key: "woreda",
    label: "Woreda / District",
    required: true,
    type: "text",
    aliases: ["woreda", "woreda_name", "district", "district_name", "town", "woreda_town"],
    positionalFallback: "column_D",
    sampleValue: "Asella",
    description: "Woreda or Town administration name (required)"
  },
  {
    key: "settlement",
    label: "Settlement / Kebele",
    required: false,
    type: "text",
    aliases: ["settlement", "settlement_name", "kebele", "kebele_name", "ganda", "village", "site"],
    sampleValue: "",
    description: "Optional settlement or kebele name"
  },
  {
    key: "campaignYear",
    label: "Campaign Year",
    required: false,
    type: "int",
    aliases: ["campaign_year", "year", "camp_year"],
    sampleValue: 2026,
    description: "Optional campaign year check (must match selected year if present)"
  },
  {
    key: "campaignRound",
    label: "Campaign Round",
    required: false,
    type: "text",
    aliases: ["campaign_round", "round", "round_number", "round_label"],
    sampleValue: "Round 1",
    description: "Optional campaign round check (must match selected round if present)"
  },
  {
    key: "campaignDay",
    label: "Campaign Day",
    required: false,
    type: "day",
    aliases: ["campaign_day", "day", "day_number", "day_label", "reporting_day"],
    sampleValue: "Day 1",
    description: "Day number or label (auto-detected from Day1..Day6 sheet name if omitted)"
  },
  {
    key: "reportingDate",
    label: "Reporting Date",
    required: false,
    type: "date",
    aliases: ["reporting_date", "report_date", "date", "campaign_date", "entry_date"],
    sampleValue: "2026-03-01",
    description: "Campaign reporting date (YYYY-MM-DD or Excel date)"
  }
];
var VACCINATION_COHORT_FIELDS = [
  {
    key: "plannedTarget",
    label: "Planned Target (0-59m)",
    required: false,
    type: "int",
    aliases: ["planned_target", "total_planned_target", "target", "target_population", "target_0_59m", "planned_pop"],
    positionalFallback: "column_F",
    sampleValue: 18500,
    description: "Woreda planned target population"
  },
  {
    key: "age0_11VaccBefore",
    label: "0-11m Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["0_11m_vacc_before", "0_11_vaccinated_before", "age_0_11m_vaccinated_before", "0_11m_prev_vacc", "0_11m_vacc"],
    positionalFallback: "column_H",
    sampleValue: 420,
    description: "Children 0\u201311 months previously vaccinated"
  },
  {
    key: "age0_11NotVaccBefore",
    label: "0-11m Not Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["0_11m_not_vacc_before", "0_11_not_vaccinated_before", "age_0_11m_not_vaccinated_before", "0_11m_unvacc", "0_11m_zero_dose"],
    positionalFallback: "column_I",
    sampleValue: 65,
    description: "Children 0\u201311 months not previously vaccinated"
  },
  {
    key: "age12_59VaccBefore",
    label: "12-59m Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["12_59m_vacc_before", "12_59_vaccinated_before", "age_12_59m_vaccinated_before", "12_59m_prev_vacc", "12_59m_vacc"],
    positionalFallback: "column_J",
    sampleValue: 2650,
    description: "Children 12\u201359 months previously vaccinated"
  },
  {
    key: "age12_59NotVaccBefore",
    label: "12-59m Not Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["12_59m_not_vacc_before", "12_59_not_vaccinated_before", "age_12_59m_not_vaccinated_before", "12_59m_unvacc"],
    positionalFallback: "column_K",
    sampleValue: 110,
    description: "Children 12\u201359 months not previously vaccinated"
  },
  {
    key: "age60_120VaccBefore",
    label: "60-120m Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["60_120m_vacc_before", "60_120_vaccinated_before", "age_60_120m_vaccinated_before", "60_120m_vacc"],
    positionalFallback: "column_L",
    sampleValue: 310,
    description: "Children 60\u2013120 months previously vaccinated"
  },
  {
    key: "age60_120NotVaccBefore",
    label: "60-120m Not Vaccinated Before",
    required: false,
    type: "int",
    aliases: ["60_120m_not_vacc_before", "60_120_not_vaccinated_before", "age_60_120m_not_vaccinated_before", "60_120m_unvacc"],
    positionalFallback: "column_M",
    sampleValue: 25,
    description: "Children 60\u2013120 months not previously vaccinated"
  }
];
var DATASET_DEFINITIONS = {
  COMBINED_DAILY_WORKBOOK: {
    id: "COMBINED_DAILY_WORKBOOK",
    title: "Combined Daily Campaign Workbook (Round 1 / Full SIA)",
    subtitle: "Multi-worksheet daily operational dataset (Targets, 0-120m Vaccination, nOPV2/bOPV Stock, AFP/AEFI, SocMob, Zero-Dose & Teams)",
    targetTables: [
      "campaign_targets",
      "daily_reports",
      "vaccination_records",
      "vaccine_inventory",
      "surveillance_alerts",
      "social_mobilization_records",
      "zero_dose_records",
      "under_vaccinated_records",
      "vaccination_teams"
    ],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      ...VACCINATION_COHORT_FIELDS,
      { key: "nopv2Rec", label: "nOPV2 Vials Received", type: "int", aliases: ["nopv2_received", "nopv2_rec", "nopv2_vials_received"], positionalFallback: "column_Q", sampleValue: 90, description: "nOPV2 vials received" },
      { key: "nopv2Used", label: "nOPV2 Vials Used", type: "int", aliases: ["nopv2_used", "nopv2_vials_used"], positionalFallback: "column_R", sampleValue: 70, description: "nOPV2 vials fully used" },
      { key: "nopv2Part", label: "nOPV2 Partially Used", type: "int", aliases: ["nopv2_part", "nopv2_partially_used"], positionalFallback: "column_S", sampleValue: 2, description: "nOPV2 partially used vials" },
      { key: "nopv2RetGood", label: "nOPV2 Returned Good", type: "int", aliases: ["nopv2_returned_good", "nopv2_ret_good", "nopv2_vials_returned_unused_good"], positionalFallback: "column_T", sampleValue: 15, description: "nOPV2 unused vials returned in good condition" },
      { key: "nopv2Broken", label: "nOPV2 Broken", type: "int", aliases: ["nopv2_broken", "nopv2_vials_broken"], positionalFallback: "column_U", sampleValue: 0, description: "nOPV2 broken vials" },
      { key: "nopv2BadVvm", label: "nOPV2 Bad VVM", type: "int", aliases: ["nopv2_bad_vvm", "nopv2_vvm", "nopv2_vials_returned_bad_vvm"], positionalFallback: "column_V", sampleValue: 0, description: "nOPV2 vials with bad VVM" },
      { key: "nopv2Lost", label: "nOPV2 Lost", type: "int", aliases: ["nopv2_lost", "nopv2_vials_lost"], positionalFallback: "column_W", sampleValue: 0, description: "nOPV2 lost vials" },
      { key: "bopvRec", label: "bOPV Vials Received", type: "int", aliases: ["bopv_received", "bopv_rec", "bopv_vials_received"], positionalFallback: "column_Y", sampleValue: 180, description: "bOPV vials received" },
      { key: "bopvUsed", label: "bOPV Vials Used", type: "int", aliases: ["bopv_used", "bopv_vials_used"], positionalFallback: "column_Z", sampleValue: 160, description: "bOPV vials fully used" },
      { key: "bopvPart", label: "bOPV Partially Used", type: "int", aliases: ["bopv_part", "bopv_partially_used"], positionalFallback: "column_AA", sampleValue: 4, description: "bOPV partially used vials" },
      { key: "bopvRetGood", label: "bOPV Returned Good", type: "int", aliases: ["bopv_returned_good", "bopv_ret_good", "bopv_vials_returned_unused_good"], positionalFallback: "column_AB", sampleValue: 16, description: "bOPV unused vials returned in good condition" },
      { key: "bopvBroken", label: "bOPV Broken", type: "int", aliases: ["bopv_broken", "bopv_vials_broken"], positionalFallback: "column_AC", sampleValue: 0, description: "bOPV broken vials" },
      { key: "bopvBadVvm", label: "bOPV Bad VVM", type: "int", aliases: ["bopv_bad_vvm", "bopv_vvm", "bopv_vials_returned_bad_vvm"], positionalFallback: "column_AD", sampleValue: 0, description: "bOPV vials with bad VVM" },
      { key: "bopvLost", label: "bOPV Lost", type: "int", aliases: ["bopv_lost", "bopv_vials_lost"], positionalFallback: "column_AE", sampleValue: 0, description: "bOPV lost vials" },
      { key: "afpCount", label: "AFP Suspect Cases", type: "int", aliases: ["afp", "afp_cases", "afp_count", "afp_alerts"], positionalFallback: "column_AG", sampleValue: 0, description: "Acute Flaccid Paralysis alerts count" },
      { key: "aefiCount", label: "AEFI Cases", type: "int", aliases: ["aefi", "aefi_cases", "aefi_count", "aefi_alerts"], positionalFallback: "column_AH", sampleValue: 0, description: "Adverse Events Following Immunization count" },
      { key: "hhVisited", label: "Households Visited", type: "int", aliases: ["households_visited", "hh_visited", "hh_mobilized"], positionalFallback: "column_AI", sampleValue: 2100, description: "Households visited by mobilizers" },
      { key: "groupDisc", label: "Caregivers Group Discussions", type: "int", aliases: ["group_discussions", "caregivers_group_discussions", "group_disc"], positionalFallback: "column_AJ", sampleValue: 85, description: "Caregiver group discussions" },
      { key: "homeIpc", label: "Caregivers Home IPC", type: "int", aliases: ["home_ipc", "caregivers_home_ipc", "ipc"], positionalFallback: "column_AK", sampleValue: 940, description: "Home IPC caregiver sessions" },
      { key: "zdIdentified", label: "Zero-Dose Identified", type: "int", aliases: ["zero_dose_identified", "zd_identified", "zd_id"], positionalFallback: "column_AL", sampleValue: 18, description: "Zero-dose children identified" },
      { key: "zdVaccinated", label: "Zero-Dose Vaccinated", type: "int", aliases: ["zero_dose_vaccinated", "zd_vaccinated", "zd_vacc"], positionalFallback: "column_AM", sampleValue: 18, description: "Zero-dose children vaccinated" },
      { key: "uvIdentified", label: "Under-Vaccinated Identified", type: "int", aliases: ["under_vaccinated_identified", "uv_identified", "uv_id"], positionalFallback: "column_AN", sampleValue: 30, description: "Under-vaccinated children identified" },
      { key: "uvVaccinated", label: "Under-Vaccinated Vaccinated", type: "int", aliases: ["under_vaccinated_vaccinated", "uv_vaccinated", "uv_vacc"], positionalFallback: "column_AO", sampleValue: 28, description: "Under-vaccinated children vaccinated" },
      { key: "teamsPlanned", label: "Teams Planned / Deployed", type: "int", aliases: ["teams_planned", "teams_deployed", "planned_teams"], positionalFallback: "column_AP", sampleValue: 24, description: "Vaccination teams deployed" },
      { key: "teamsReported", label: "Teams Reported", type: "int", aliases: ["teams_reported", "reported_teams"], positionalFallback: "column_AQ", sampleValue: 24, description: "Vaccination teams that submitted reports" },
      { key: "remarks", label: "Remarks", type: "text", aliases: ["remarks", "notes", "comment", "comments"], positionalFallback: "column_AR", sampleValue: "Round 1 verified field entry", description: "Operational notes/remarks" }
    ]
  },
  VACCINATION_COVERAGE: {
    id: "VACCINATION_COVERAGE",
    title: "Administrative Vaccination Coverage & Targets",
    subtitle: "Planned targets and age-disaggregated doses (0\u201311m, 12\u201359m, 60\u2013120m) per woreda & campaign day",
    targetTables: ["campaign_targets", "daily_reports", "vaccination_records"],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      ...VACCINATION_COHORT_FIELDS,
      { key: "remarks", label: "Remarks", type: "text", aliases: ["remarks", "notes", "comment"], sampleValue: "Verified tally", description: "Optional administrative remarks" }
    ]
  },
  TEAM_REPORTING: {
    id: "TEAM_REPORTING",
    title: "Vaccination Team Deployment & Reporting",
    subtitle: "Teams deployed, expected to report, and reported per campaign day and woreda",
    targetTables: ["daily_reports", "vaccination_teams"],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: "teamsDeployed", label: "Teams Deployed", required: true, type: "int", aliases: ["teams_deployed", "teams_planned", "deployed_teams"], sampleValue: 28, description: "Number of deployed vaccination teams" },
      { key: "teamsExpected", label: "Teams Expected to Report", type: "int", aliases: ["teams_expected_to_report", "teams_expected", "expected_teams"], sampleValue: 28, description: "Teams expected to report (defaults to deployed)" },
      { key: "teamsReported", label: "Teams Reported", required: true, type: "int", aliases: ["teams_reported", "reported_teams", "teams_submitted"], sampleValue: 27, description: "Teams that reported on time" },
      { key: "geoNote", label: "Geographical Assignment Note", type: "text", aliases: ["geographical_assignment_note", "assignment_note", "geo_note"], sampleValue: "Kebeles 01-09 covered", description: "Optional team deployment area note" },
      { key: "performanceNotes", label: "Performance Notes", type: "text", aliases: ["performance_notes", "notes", "remarks"], sampleValue: "1 mobile team delayed due to rain", description: "Optional performance notes" }
    ]
  },
  VACCINE_UTILIZATION: {
    id: "VACCINE_UTILIZATION",
    title: "Vaccine Utilization & Cold-Chain Stock",
    subtitle: "Vaccine stock balances, vials used, wastage, VVM status, and batch ledger entries (nOPV2 / bOPV / IPV)",
    targetTables: ["daily_reports", "vaccine_inventory", "vaccine_transactions"],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: "vaccineType", label: "Vaccine Type", required: true, type: "enum", aliases: ["vaccine_type", "vaccine", "antigen", "product"], sampleValue: "nOPV2", description: "nOPV2, bOPV, IPV, or OTHER" },
      { key: "vialsOpening", label: "Vials Opening Balance", type: "int", aliases: ["vials_opening", "opening_vials", "opening_balance"], sampleValue: 10, description: "Opening balance vials" },
      { key: "vialsReceived", label: "Vials Received", type: "int", aliases: ["vials_received", "received_vials", "vials_rec"], sampleValue: 80, description: "Received vials" },
      { key: "vialsDistributed", label: "Vials Distributed", type: "int", aliases: ["vials_distributed", "distributed_vials"], sampleValue: 0, description: "Distributed vials" },
      { key: "vialsUsed", label: "Vials Used", required: true, type: "int", aliases: ["vials_used", "used_vials"], sampleValue: 65, description: "Vials fully used" },
      { key: "vialsPartiallyUsed", label: "Vials Partially Used", type: "int", aliases: ["vials_partially_used", "partially_used_vials", "partial_vials"], sampleValue: 3, description: "Vials partially used" },
      { key: "vialsReturnedGood", label: "Vials Returned (Unused Good)", type: "int", aliases: ["vials_returned_unused_good", "vials_returned_good", "returned_good"], sampleValue: 20, description: "Unused vials returned in good condition" },
      { key: "vialsBroken", label: "Vials Broken", type: "int", aliases: ["vials_broken", "broken_vials"], sampleValue: 1, description: "Broken vials" },
      { key: "vialsBadVvm", label: "Vials Bad VVM", type: "int", aliases: ["vials_returned_bad_vvm", "vials_bad_vvm", "bad_vvm"], sampleValue: 0, description: "Vials returned with bad VVM" },
      { key: "vialsLost", label: "Vials Lost", type: "int", aliases: ["vials_lost", "lost_vials"], sampleValue: 0, description: "Lost or unaccounted vials" },
      { key: "batchNumber", label: "Batch Number", type: "text", aliases: ["batch_number", "lot_number", "batch"], sampleValue: "NOPV-2026-A1", description: "Optional vaccine lot/batch number" },
      { key: "expiryDate", label: "Expiry Date", type: "date", aliases: ["expiry_date", "exp_date"], sampleValue: "2027-06-30", description: "Optional batch expiry date" },
      { key: "vvmStage", label: "VVM Stage (1-4)", type: "int", aliases: ["vvm_stage", "vvm"], sampleValue: 1, description: "Optional VVM stage 1 to 4" },
      { key: "referenceNote", label: "Reference Note", type: "text", aliases: ["reference_note", "remarks", "notes"], sampleValue: "Cold chain verified", description: "Optional vaccine ledger note" }
    ]
  },
  SURVEILLANCE_SECURITY: {
    id: "SURVEILLANCE_SECURITY",
    title: "Surveillance (AFP/AEFI) & Security-Affected Areas",
    subtitle: "Security-affected settlement accessibility, unreached populations, and AFP/AEFI surveillance alerts",
    targetTables: ["security_affected_areas", "daily_reports", "surveillance_alerts"],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: "accessibilityStatus", label: "Accessibility Status", type: "enum", aliases: ["accessibility_status", "access_status", "security_status"], sampleValue: "PARTIALLY_ACCESSIBLE", description: "ACCESSIBLE, PARTIALLY_ACCESSIBLE, INACCESSIBLE, ACCESS_RESTORED, UNDER_ASSESSMENT" },
      { key: "unreachedPopulation", label: "Unreached Population", type: "int", aliases: ["unreached_population", "unreached_pop", "unreached_children"], sampleValue: 1200, description: "Estimated unreached population in settlement" },
      { key: "securityClassification", label: "Security Classification", type: "text", aliases: ["security_classification", "classification", "security_type"], sampleValue: "CONFLICT_AFFECTED", description: "Security classification label" },
      { key: "afpCount", label: "AFP Cases", type: "int", aliases: ["afp", "afp_cases", "afp_count"], sampleValue: 0, description: "Suspected AFP case alerts" },
      { key: "aefiCount", label: "AEFI Cases", type: "int", aliases: ["aefi", "aefi_cases", "aefi_count"], sampleValue: 1, description: "AEFI alerts" },
      { key: "responsibleOfficer", label: "Responsible Officer", type: "text", aliases: ["responsible_officer", "responsible_officer_name", "officer"], sampleValue: "Dr. Dawit Bekele", description: "Designated follow-up officer" },
      { key: "followUpNotes", label: "Operational / Follow-Up Notes", type: "text", aliases: ["follow_up_notes", "operational_remarks", "remarks", "notes"], sampleValue: "Hit-and-run outreach coordinated", description: "Surveillance/security follow-up details" }
    ]
  },
  ZERO_DOSE_MISSED: {
    id: "ZERO_DOSE_MISSED",
    title: "Zero-Dose & Under-Vaccinated Children",
    subtitle: "Identified, linked, and vaccinated zero-dose and under-vaccinated children tracking",
    targetTables: ["daily_reports", "zero_dose_records", "under_vaccinated_records"],
    supportsMultiDaySheets: true,
    fields: [
      ...CORE_GEO_FIELDS,
      { key: "zdIdentified", label: "Zero-Dose Identified", type: "int", aliases: ["zd_identified", "zero_dose_identified"], sampleValue: 22, description: "Zero-dose children identified" },
      { key: "zdLinked", label: "Zero-Dose Linked", type: "int", aliases: ["zd_linked", "zero_dose_linked"], sampleValue: 20, description: "Zero-dose children linked to RI" },
      { key: "zdVaccinated", label: "Zero-Dose Vaccinated", type: "int", aliases: ["zd_vaccinated", "zero_dose_vaccinated"], sampleValue: 20, description: "Zero-dose children vaccinated" },
      { key: "uvIdentified", label: "Under-Vaccinated Identified", type: "int", aliases: ["uv_identified", "under_vaccinated_identified"], sampleValue: 35, description: "Under-vaccinated children identified" },
      { key: "uvLinked", label: "Under-Vaccinated Linked", type: "int", aliases: ["uv_linked", "under_vaccinated_linked"], sampleValue: 32, description: "Under-vaccinated children linked to RI" },
      { key: "uvVaccinated", label: "Under-Vaccinated Vaccinated", type: "int", aliases: ["uv_vaccinated", "under_vaccinated_vaccinated"], sampleValue: 32, description: "Under-vaccinated children vaccinated" },
      { key: "uniqueChildCode", label: "Unique Child Code (Optional)", type: "text", aliases: ["unique_child_code", "child_code"], sampleValue: "", description: "Optional deduplication code" },
      { key: "followUpNotes", label: "Follow-up Notes", type: "text", aliases: ["follow_up_notes", "notes", "remarks"], sampleValue: "Referred to local health post", description: "Optional follow-up notes" }
    ]
  },
  REGIONAL_ZONAL_WOREDA_SUMMARY: {
    id: "REGIONAL_ZONAL_WOREDA_SUMMARY",
    title: "Regional / Zonal / Woreda Targets & Summary",
    subtitle: "Planned target allocations (0\u201311m, 12\u201359m, 60\u2013120m, total) and woreda/kebele baseline summaries",
    targetTables: ["campaign_targets"],
    supportsMultiDaySheets: false,
    fields: [
      ...CORE_GEO_FIELDS.filter((f) => f.key !== "campaignDay" && f.key !== "reportingDate"),
      { key: "plannedTarget", label: "Total Planned Target", required: true, type: "int", aliases: ["planned_target", "total_planned_target", "target", "target_population"], sampleValue: 24500, description: "Total planned target population" },
      { key: "target0_11m", label: "Target 0-11m", type: "int", aliases: ["target_0_11m", "0_11m_target"], sampleValue: 4900, description: "Target cohort 0\u201311 months" },
      { key: "target12_59m", label: "Target 12-59m", type: "int", aliases: ["target_12_59m", "12_59m_target"], sampleValue: 19600, description: "Target cohort 12\u201359 months" },
      { key: "target60_120m", label: "Target 60-120m", type: "int", aliases: ["target_60_120m", "60_120m_target"], sampleValue: 0, description: "Optional target cohort 60\u2013120 months" },
      { key: "dailyTargetOverride", label: "Daily Target Override", type: "int", aliases: ["daily_target_override", "daily_target"], sampleValue: 6125, description: "Optional fixed daily target override" }
    ]
  }
};
function colIndexToLetters(idxZeroBased) {
  let n = idxZeroBased + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
function excelCellToString(val) {
  if (val == null) return "";
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? "" : val.toISOString().slice(0, 10);
  }
  if (typeof val === "object") {
    if ("result" in val && val.result !== void 0) {
      if (val.result instanceof Date) return val.result.toISOString().slice(0, 10);
      return String(val.result);
    }
    if ("formula" in val) return `=${val.formula}`;
    if ("text" in val && val.text !== void 0) return String(val.text);
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => String(r.text || "")).join("");
    }
  }
  return String(val);
}
function parseCsvMatrix(content) {
  const clean = content.replace(/^\uFEFF/, "");
  const rows = [];
  let currentRow = [];
  let currentField = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }
  return rows;
}
var KNOWN_HEADER_HINTS = /* @__PURE__ */ new Set([
  "region",
  "zone",
  "woreda",
  "district",
  "settlement",
  "kebele",
  "target",
  "planned_target",
  "total_planned_target",
  "day",
  "campaign_day",
  "date",
  "reporting_date",
  "vaccine_type",
  "vials_used",
  "teams_deployed",
  "teams_reported",
  "afp",
  "aefi",
  "accessibility_status",
  "unreached_population",
  "zd_identified",
  "uv_identified"
]);
function detectSheetStructure(sheetName, matrix) {
  const maxScan = Math.min(matrix.length, 10);
  const maxCols = Math.min(
    120,
    matrix.reduce((mx, row) => Math.max(mx, row.length), 0)
  );
  let bestHeaderRow = 1;
  let bestScore = -1;
  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r] || [];
    let score = 0;
    let nonEmpty = 0;
    for (let c = 0; c < maxCols; c++) {
      const txt = (row[c] || "").trim();
      if (!txt) continue;
      nonEmpty++;
      const tok = normalizeHeaderToken(txt);
      if (KNOWN_HEADER_HINTS.has(tok) || tok.includes("woreda") || tok.includes("zone") || tok.includes("vacc")) {
        score += 5;
      } else if (!/^-?\d+(\.\d+)?$/.test(txt)) {
        score += 1;
      }
    }
    if (nonEmpty >= 2 && score > bestScore) {
      bestScore = score;
      bestHeaderRow = r + 1;
    }
  }
  let isOhbPositionalLayout = false;
  if (bestHeaderRow >= 3 && matrix.length >= 5) {
    const joinedR1_4 = matrix.slice(0, 4).map((row) => row.slice(0, 35).join(" ")).join(" ").toLowerCase();
    const colCHasZone = [0, 1, 2, 3].some((r) => /zone/i.test((matrix[r]?.[2] || "").trim()));
    const colDHasWoreda = [0, 1, 2, 3].some((r) => /woreda/i.test((matrix[r]?.[3] || "").trim()));
    if (colCHasZone && colDHasWoreda && (joinedR1_4.includes("nopv2") || joinedR1_4.includes("bopv") || joinedR1_4.includes("0-11"))) {
      isOhbPositionalLayout = true;
    }
  }
  const dataStartRowNumber = isOhbPositionalLayout ? Math.max(5, bestHeaderRow + 1) : bestHeaderRow + 1;
  const columns = [];
  for (let c = 0; c < maxCols; c++) {
    const colLetter = colIndexToLetters(c);
    const colKey = `column_${colLetter}`;
    let label = "";
    if (isOhbPositionalLayout) {
      const parts = [0, 1, 2, 3].map((r) => (matrix[r]?.[c] || "").trim()).filter((v, idx, arr) => v !== "" && arr.indexOf(v) === idx);
      label = parts.join(" / ");
    } else {
      label = (matrix[bestHeaderRow - 1]?.[c] || "").trim();
    }
    const samples = [];
    for (let r = dataStartRowNumber - 1; r < matrix.length && samples.length < 3; r++) {
      const v = (matrix[r]?.[c] || "").trim();
      if (v) samples.push(v);
    }
    if (!label && samples.length === 0) continue;
    columns.push({
      colKey,
      colLetter,
      label: label || `Column ${colLetter}`,
      sampleValues: samples
    });
  }
  const rows = [];
  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r] || [];
    const cells = /* @__PURE__ */ Object.create(null);
    let hasValue = false;
    for (let c = 0; c < maxCols; c++) {
      const val = (row[c] ?? "").trim();
      if (val !== "") hasValue = true;
      const colKey = `column_${colIndexToLetters(c)}`;
      cells[colKey] = val;
    }
    if (hasValue) {
      rows.push({
        rowNumber: r + 1,
        worksheet: sheetName,
        cells
      });
    }
  }
  const dayMatch = sheetName.match(/(?:day|d)\s*[-_ ]*(\d+)/i);
  const detectedDayNumber = dayMatch ? Number(dayMatch[1]) : null;
  const isSummarySheet = /^summary|overview|dashboard|pivot/i.test(sheetName.trim());
  return {
    worksheet: sheetName,
    isSummarySheet,
    detectedDayNumber,
    headerRowNumber: bestHeaderRow,
    dataStartRowNumber,
    totalRows: rows.length,
    dataRowCount: rows.filter((r) => r.rowNumber >= dataStartRowNumber).length,
    isOhbPositionalLayout,
    columns,
    rows
  };
}
function validateUploadMagicBytes(buffer, ext) {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: "Uploaded file is empty." };
  }
  if (ext === "xlsx") {
    if (buffer.length < 4 || buffer[0] !== 80 || buffer[1] !== 75) {
      return { ok: false, error: "File content does not match valid .xlsx OOXML format (missing PK signature)." };
    }
    return { ok: true };
  }
  if (ext === "xls") {
    const isOle2 = buffer.length >= 4 && buffer[0] === 208 && buffer[1] === 207 && buffer[2] === 17 && buffer[3] === 224;
    const headText = buffer.subarray(0, 256).toString("utf8").trimStart();
    const isXmlSpreadsheet = headText.startsWith("<?xml") || headText.startsWith("<Workbook");
    if (!isOle2 && !isXmlSpreadsheet) {
      return { ok: false, error: "File content does not match valid legacy .xls Excel format." };
    }
    return { ok: true };
  }
  if (ext === "csv") {
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (sample.includes(0)) {
      return { ok: false, error: "Uploaded CSV contains binary null bytes and cannot be parsed safely." };
    }
    return { ok: true };
  }
  return { ok: false, error: "Unsupported file format. Only .xlsx, .xls, and .csv files are accepted." };
}
async function parseUploadedSpreadsheet(buffer, ext) {
  const sheets = [];
  const MAX_ROWS_PER_SHEET = 25e3;
  if (ext === "csv") {
    const matrix = parseCsvMatrix(buffer.toString("utf8")).slice(0, MAX_ROWS_PER_SHEET);
    sheets.push(detectSheetStructure("CSV_Data", matrix));
  } else if (ext === "xlsx") {
    const wb = new ExcelJS3.Workbook();
    await wb.xlsx.load(buffer);
    wb.eachSheet((ws) => {
      const matrix = [];
      const rowLimit = Math.min(ws.rowCount || 0, MAX_ROWS_PER_SHEET);
      const colLimit = Math.min(ws.columnCount || 65, 120);
      for (let r = 1; r <= rowLimit; r++) {
        const rowObj = ws.getRow(r);
        const arr = [];
        let hasData = false;
        for (let c = 1; c <= colLimit; c++) {
          const text = excelCellToString(rowObj.getCell(c).value).trim();
          if (text) hasData = true;
          arr.push(text);
        }
        matrix.push(hasData ? arr : []);
      }
      sheets.push(detectSheetStructure(ws.name, matrix));
    });
  } else if (ext === "xls") {
    const wb = XLSX.read(buffer, {
      type: "buffer",
      cellDates: true,
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      WTF: false,
      sheetRows: MAX_ROWS_PER_SHEET
    });
    for (const sheetName of wb.SheetNames) {
      const cleanSheetName = safeKey(sheetName) || "Sheet1";
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      const aoa = XLSX.utils.sheet_to_json(ws, {
        header: 1,
        raw: false,
        defval: "",
        blankrows: true
      });
      const matrix = aoa.slice(0, MAX_ROWS_PER_SHEET).map((rawRow) => {
        if (!Array.isArray(rawRow)) return [];
        return rawRow.slice(0, 120).map((cell) => {
          if (cell instanceof Date) {
            return Number.isNaN(cell.getTime()) ? "" : cell.toISOString().slice(0, 10);
          }
          return cell == null ? "" : String(cell).trim();
        });
      });
      sheets.push(detectSheetStructure(cleanSheetName, matrix));
    }
  }
  const allColsMap = /* @__PURE__ */ new Map();
  let totalRows = 0;
  for (const s of sheets) {
    totalRows += s.dataRowCount;
    for (const c of s.columns) {
      if (!allColsMap.has(c.colKey)) {
        allColsMap.set(c.colKey, c);
      }
    }
  }
  return {
    fileExt: ext,
    sheets,
    allColumns: Array.from(allColsMap.values()),
    totalRows
  };
}
function autoMapColumns(datasetType, columns, isOhbPositionalLayout) {
  const def = DATASET_DEFINITIONS[datasetType];
  const mapping = {};
  const matchedHeaders = {};
  const usedCols = /* @__PURE__ */ new Set();
  for (const field of def.fields) {
    const candidateTokens = /* @__PURE__ */ new Set([
      normalizeHeaderToken(field.key),
      normalizeHeaderToken(field.label),
      ...field.aliases.map(normalizeHeaderToken)
    ]);
    let bestCol;
    for (const col of columns) {
      if (usedCols.has(col.colKey)) continue;
      const normLabel = normalizeHeaderToken(col.label);
      if (!normLabel) continue;
      if (candidateTokens.has(normLabel)) {
        bestCol = col;
        break;
      }
    }
    if (!bestCol) {
      for (const col of columns) {
        if (usedCols.has(col.colKey)) continue;
        const normLabel = normalizeHeaderToken(col.label);
        if (!normLabel) continue;
        for (const alias of field.aliases) {
          const normAlias = normalizeHeaderToken(alias);
          if (normAlias.length >= 4 && normLabel.includes(normAlias)) {
            bestCol = col;
            break;
          }
        }
        if (bestCol) break;
      }
    }
    if (bestCol) {
      mapping[field.key] = bestCol.colKey;
      matchedHeaders[field.key] = bestCol.label;
      usedCols.add(bestCol.colKey);
    }
  }
  if (isOhbPositionalLayout || datasetType === "COMBINED_DAILY_WORKBOOK") {
    const colSet = new Set(columns.map((c) => c.colKey));
    for (const field of def.fields) {
      if (mapping[field.key]) continue;
      if (field.positionalFallback && colSet.has(field.positionalFallback) && !usedCols.has(field.positionalFallback)) {
        const colInfo = columns.find((c) => c.colKey === field.positionalFallback);
        if (colInfo) {
          mapping[field.key] = colInfo.colKey;
          matchedHeaders[field.key] = `${colInfo.label} (OHB Layout)`;
          usedCols.add(colInfo.colKey);
        }
      }
    }
  }
  const unrecognizedColumns = columns.filter((c) => !usedCols.has(c.colKey)).map((c) => ({ colKey: c.colKey, label: c.label, sampleValues: c.sampleValues }));
  const missingRequiredFields = def.fields.filter((f) => f.required && !mapping[f.key]).map((f) => f.label);
  return { mapping, matchedHeaders, unrecognizedColumns, missingRequiredFields };
}
function detectBestDatasetType(columns, isOhbPositionalLayout) {
  if (isOhbPositionalLayout && columns.length >= 25) return "COMBINED_DAILY_WORKBOOK";
  const labels = columns.map((c) => normalizeHeaderToken(c.label)).join(" ");
  if (labels.includes("nopv2") && labels.includes("bopv")) return "COMBINED_DAILY_WORKBOOK";
  if (labels.includes("vaccine_type") && (labels.includes("vials_used") || labels.includes("vials_received"))) {
    return "VACCINE_UTILIZATION";
  }
  if (labels.includes("accessibility_status") || labels.includes("unreached_population")) {
    return "SURVEILLANCE_SECURITY";
  }
  if (labels.includes("zd_identified") || labels.includes("zero_dose_identified") || labels.includes("uv_identified")) {
    return "ZERO_DOSE_MISSED";
  }
  if (labels.includes("teams_deployed") || labels.includes("teams_reported")) {
    return "TEAM_REPORTING";
  }
  if (labels.includes("target_0_11m") || labels.includes("daily_target_override")) {
    return "REGIONAL_ZONAL_WOREDA_SUMMARY";
  }
  return "VACCINATION_COVERAGE";
}

// server/services/excelSyncService.ts
import fs10 from "node:fs";
import path10 from "node:path";
import ExcelJS4 from "exceljs";
var EXCEL_SYNC_UPLOAD_DIR = path10.resolve(process.cwd(), process.env.UPLOAD_DIR || "./uploads", "excel_sync");
function ensureSyncUploadDir() {
  fs10.mkdirSync(EXCEL_SYNC_UPLOAD_DIR, { recursive: true });
  return EXCEL_SYNC_UPLOAD_DIR;
}
function resolveSafeSyncFilePath(storedPath) {
  const root = ensureSyncUploadDir();
  const resolved = path10.resolve(root, path10.basename(storedPath));
  if (!resolved.startsWith(root + path10.sep)) {
    throw new Error("Unsafe file path rejected.");
  }
  return resolved;
}
function sanitizeUploadFilename(originalName) {
  const base = path10.basename(originalName || "upload.xlsx");
  return base.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 140) || "upload.xlsx";
}
async function loadGeoCache(db) {
  const regions = await db.query(`SELECT id, name FROM regions WHERE is_active = 1`);
  const woredas = await db.query(
    `SELECT w.id, w.name, z.id AS zone_id, z.name AS zone_name, r.id AS region_id, r.name AS region_name
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     JOIN regions r ON r.id = z.region_id
     WHERE w.is_active = 1`
  );
  const settlements = await db.query(
    `SELECT id, woreda_id, name FROM settlements WHERE is_active = 1`
  );
  const regionNames = new Set(regions.map((r) => normalizeGeoKey(r.name)));
  const woredaByKey = /* @__PURE__ */ new Map();
  const woredaByNameOnly = /* @__PURE__ */ new Map();
  for (const w of woredas) {
    const item = {
      id: Number(w.id),
      name: w.name,
      zoneId: Number(w.zone_id),
      zoneName: w.zone_name,
      regionId: Number(w.region_id),
      regionName: w.region_name
    };
    woredaByKey.set(`${normalizeGeoKey(w.zone_name)}::${normalizeGeoKey(w.name)}`, item);
    const wOnly = normalizeGeoKey(w.name);
    const list = woredaByNameOnly.get(wOnly) || [];
    list.push(item);
    woredaByNameOnly.set(wOnly, list);
  }
  const settlementByKey = /* @__PURE__ */ new Map();
  for (const s of settlements) {
    settlementByKey.set(`${Number(s.woreda_id)}::${normalizeGeoKey(s.name)}`, {
      id: Number(s.id),
      name: s.name,
      woredaId: Number(s.woreda_id)
    });
  }
  return { regionNames, woredaByKey, woredaByNameOnly, settlementByKey };
}
function parseNonNegInt(raw) {
  const s = (raw ?? "").trim();
  if (s === "") return { valid: true, provided: false, value: 0 };
  if (s.startsWith("=")) {
    return { valid: false, provided: true, value: 0, error: `Unresolved formula "${s}"` };
  }
  if (/#REF!|#DIV\/0!|#VALUE!|#N\/A|#NAME\?/i.test(s)) {
    return { valid: false, provided: true, value: 0, error: `Spreadsheet error token "${s}"` };
  }
  const num = Number(s.replace(/,/g, ""));
  if (!Number.isFinite(num)) {
    return { valid: false, provided: true, value: 0, error: `Non-numeric value "${s}"` };
  }
  if (num < 0) {
    return { valid: false, provided: true, value: 0, error: `Negative value (${s}) is not allowed` };
  }
  return { valid: true, provided: true, value: Math.round(num) };
}
function parseFlexibleDate(raw) {
  const s = (raw ?? "").trim();
  if (!s) return { valid: true, provided: false, isoDate: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = /* @__PURE__ */ new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) ? { valid: true, provided: true, isoDate: s } : { valid: false, provided: true, isoDate: null };
  }
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, "0");
    const mm = dmy[2].padStart(2, "0");
    const yyyy = dmy[3];
    const iso = `${yyyy}-${mm}-${dd}`;
    const d = /* @__PURE__ */ new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && Number(mm) <= 12 && Number(dd) <= 31 ? { valid: true, provided: true, isoDate: iso } : { valid: false, provided: true, isoDate: null };
  }
  if (/^\d{5}$/.test(s)) {
    const serial = Number(s);
    if (serial > 3e4 && serial < 65e3) {
      const utc = new Date(Date.UTC(1899, 11, 30) + serial * 864e5);
      return { valid: true, provided: true, isoDate: utc.toISOString().slice(0, 10) };
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return { valid: true, provided: true, isoDate: parsed.toISOString().slice(0, 10) };
  }
  return { valid: false, provided: true, isoDate: null };
}
function parseDayNumber(rawDay, sheetDayNumber) {
  const s = (rawDay ?? "").trim();
  if (s) {
    const m = s.match(/(\d+)/);
    if (m) return Number(m[1]);
  }
  return sheetDayNumber;
}
function normalizeVaccineType(raw) {
  const s = (raw ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!s) return null;
  if (s === "nopv2" || s === "nopv") return "nOPV2";
  if (s === "bopv") return "bOPV";
  if (s === "ipv") return "IPV";
  if (s === "other") return "OTHER";
  return null;
}
function normalizeAccessibilityStatus(raw) {
  const s = (raw ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if (["ACCESSIBLE", "PARTIALLY_ACCESSIBLE", "INACCESSIBLE", "ACCESS_RESTORED", "UNDER_ASSESSMENT"].includes(s)) {
    return s;
  }
  if (s.includes("PARTIAL")) return "PARTIALLY_ACCESSIBLE";
  if (s.includes("INACCESS")) return "INACCESSIBLE";
  if (s.includes("RESTORED")) return "ACCESS_RESTORED";
  if (s.includes("ACCESS")) return "ACCESSIBLE";
  if (s.includes("ASSESS")) return "UNDER_ASSESSMENT";
  return null;
}
async function generateOfficialTemplateWorkbook(db, datasetType) {
  const def = DATASET_DEFINITIONS[datasetType];
  if (!def) throw new Error("Unsupported dataset type.");
  const sampleWoreda = await db.queryOne(
    `SELECT z.name AS zone_name, w.name AS woreda_name
     FROM woredas w JOIN zones z ON z.id = w.zone_id
     WHERE w.is_active = 1
     ORDER BY w.id LIMIT 1`
  );
  const wb = new ExcelJS4.Workbook();
  wb.creator = "OHB-PCMS";
  wb.created = /* @__PURE__ */ new Date();
  const sheetName = def.supportsMultiDaySheets ? "Day1" : "Campaign_Data";
  const ws = wb.addWorksheet(sheetName);
  const headers = def.fields.map((f) => f.label);
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { name: "Arial", bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF485EA9" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  headerRow.height = 28;
  const sampleRowValues = def.fields.map((f) => {
    if (f.key === "zone" && sampleWoreda?.zone_name) return sampleWoreda.zone_name;
    if (f.key === "woreda" && sampleWoreda?.woreda_name) return sampleWoreda.woreda_name;
    return f.sampleValue;
  });
  ws.addRow(sampleRowValues);
  def.fields.forEach((f, idx) => {
    const col = ws.getColumn(idx + 1);
    col.width = Math.max(18, Math.min(34, f.label.length + 6));
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const dictSheet = wb.addWorksheet("Field_Guide");
  const dHdr = dictSheet.addRow(["Column Header", "Required", "Data Type", "Description", "Accepted Synonyms / Notes"]);
  dHdr.eachCell((cell) => {
    cell.font = { name: "Arial", bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF3A99CF" } };
  });
  for (const f of def.fields) {
    dictSheet.addRow([
      f.label,
      f.required ? "YES" : "NO",
      f.type.toUpperCase(),
      f.description,
      f.aliases.join(", ")
    ]);
  }
  dictSheet.getColumn(1).width = 28;
  dictSheet.getColumn(2).width = 12;
  dictSheet.getColumn(3).width = 14;
  dictSheet.getColumn(4).width = 48;
  dictSheet.getColumn(5).width = 48;
  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}
async function createInitialSyncJob(db, params) {
  const campaign = await db.queryOne(`SELECT id, campaign_year, round_number, round_label, name FROM campaigns WHERE id = $1`, [params.campaignId]);
  if (!campaign) {
    throw new Error("Target campaign year/round not found.");
  }
  const parsed = await parseUploadedSpreadsheet(params.fileBuffer, params.fileExt);
  if (parsed.sheets.length === 0) {
    throw new Error("Uploaded file contains no readable worksheets.");
  }
  const uploadDir2 = ensureSyncUploadDir();
  const safeBase = sanitizeUploadFilename(params.fileName);
  const storedFileName = `${Date.now()}_${params.checksum.slice(0, 10)}_${safeBase}`;
  const storedPath = path10.join(uploadDir2, storedFileName);
  if (!storedPath.startsWith(uploadDir2 + path10.sep)) {
    throw new Error("Unsafe upload storage path rejected.");
  }
  fs10.writeFileSync(storedPath, params.fileBuffer);
  const primaryDataSheet = parsed.sheets.find((s) => !s.isSummarySheet) || parsed.sheets[0];
  const detectedDatasetType = params.datasetType && DATASET_DEFINITIONS[params.datasetType] ? params.datasetType : detectBestDatasetType(parsed.allColumns, primaryDataSheet.isOhbPositionalLayout);
  const auto = autoMapColumns(detectedDatasetType, parsed.allColumns, primaryDataSheet.isOhbPositionalLayout);
  const defaultSheets = parsed.sheets.filter((s) => !s.isSummarySheet).map((s) => s.worksheet);
  const jobId = await db.insertReturningId(
    `INSERT INTO excel_sync_jobs (
      campaign_id, campaign_year, round_number, dataset_type,
      file_name, file_ext, file_size_bytes, file_checksum_sha256, stored_file_path,
      sync_status, selected_worksheets_json, mapping_json, total_rows, uploaded_by
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING_VALIDATION',$10,$11,$12,$13)`,
    [
      campaign.id,
      campaign.campaign_year,
      campaign.round_number,
      detectedDatasetType,
      params.fileName,
      params.fileExt,
      params.fileBuffer.length,
      params.checksum,
      storedFileName,
      JSON.stringify(defaultSheets),
      JSON.stringify(auto.mapping),
      parsed.totalRows,
      params.userId
    ]
  );
  return {
    jobId,
    campaign,
    detectedDatasetType,
    parsed,
    suggestedMapping: auto.mapping,
    matchedHeaders: auto.matchedHeaders,
    unrecognizedColumns: auto.unrecognizedColumns,
    missingRequiredFields: auto.missingRequiredFields
  };
}
async function validateSyncJob(db, opts) {
  const job = await db.queryOne(`SELECT * FROM excel_sync_jobs WHERE id = $1`, [opts.jobId]);
  if (!job) throw new Error("Excel sync job not found.");
  const targetCampaignId = opts.campaignId || Number(job.campaign_id);
  const campaign = await db.queryOne(
    `SELECT id, name, campaign_year, round_number, round_label, total_days FROM campaigns WHERE id = $1`,
    [targetCampaignId]
  );
  if (!campaign) throw new Error("Target campaign not found.");
  const datasetType = opts.datasetType && DATASET_DEFINITIONS[opts.datasetType] ? opts.datasetType : String(job.dataset_type);
  const def = DATASET_DEFINITIONS[datasetType];
  const conflictMode = ["INSERT_NEW", "UPDATE_EXISTING", "UPSERT"].includes(String(opts.conflictMode)) ? opts.conflictMode : String(job.conflict_mode || "UPSERT");
  const targetReportStatus = ["DRAFT", "SUBMITTED", "APPROVED"].includes(String(opts.targetReportStatus)) ? opts.targetReportStatus : String(job.target_report_status || "APPROVED");
  const fullPath = resolveSafeSyncFilePath(String(job.stored_file_path));
  if (!fs10.existsSync(fullPath)) {
    throw new Error("Stored source Excel file is missing from server storage.");
  }
  const fileBuf = fs10.readFileSync(fullPath);
  const parsed = await parseUploadedSpreadsheet(fileBuf, String(job.file_ext));
  const selectedWorksheets = Array.isArray(opts.selectedWorksheets) && opts.selectedWorksheets.length > 0 ? opts.selectedWorksheets.map(String) : JSON.parse(String(job.selected_worksheets_json || "[]"));
  const wsSet = new Set(
    selectedWorksheets.length > 0 ? selectedWorksheets : parsed.sheets.filter((s) => !s.isSummarySheet).map((s) => s.worksheet)
  );
  const primarySheet = parsed.sheets.find((s) => wsSet.has(s.worksheet)) || parsed.sheets[0];
  const auto = autoMapColumns(datasetType, parsed.allColumns, primarySheet?.isOhbPositionalLayout || false);
  const incomingMapping = {};
  const rawMapping = opts.mapping && typeof opts.mapping === "object" ? opts.mapping : JSON.parse(String(job.mapping_json || "{}"));
  for (const field of def.fields) {
    const k = safeKey(rawMapping[field.key] ?? auto.mapping[field.key] ?? "");
    if (k) incomingMapping[field.key] = k;
  }
  const mappedColKeys = new Set(Object.values(incomingMapping));
  const unrecognizedColumns = parsed.allColumns.filter((c) => !mappedColKeys.has(c.colKey)).map((c) => ({ colKey: c.colKey, label: c.label, sampleValues: c.sampleValues }));
  const missingRequiredFields = def.fields.filter((f) => f.required && !incomingMapping[f.key]).map((f) => f.label);
  const geoCache = await loadGeoCache(db);
  const days = await db.query(
    `SELECT id, day_number, day_label, campaign_date FROM campaign_days WHERE campaign_id = $1 ORDER BY day_number`,
    [campaign.id]
  );
  const dayByNumber = new Map(days.map((d) => [Number(d.day_number), d]));
  const dayByDate = new Map(days.map((d) => [String(d.campaign_date), d]));
  const existingDailyMap = /* @__PURE__ */ new Map();
  const existingDailyRows = await db.query(`SELECT id, campaign_day_id, woreda_id, settlement_id, is_locked FROM daily_reports WHERE campaign_id = $1`, [campaign.id]);
  for (const dr of existingDailyRows) {
    existingDailyMap.set(`${dr.campaign_day_id}::${dr.woreda_id}::${dr.settlement_id ?? "NULL"}`, {
      id: Number(dr.id),
      is_locked: Number(dr.is_locked)
    });
  }
  const existingTargetsSet = /* @__PURE__ */ new Set();
  const targetRows = await db.query(
    `SELECT woreda_id, settlement_id FROM campaign_targets WHERE campaign_id = $1`,
    [campaign.id]
  );
  for (const t of targetRows) {
    existingTargetsSet.add(`${t.woreda_id}::${t.settlement_id ?? "NULL"}`);
  }
  const existingSecuritySet = /* @__PURE__ */ new Set();
  const secRows = await db.query(
    `SELECT woreda_id, settlement_id FROM security_affected_areas WHERE campaign_id = $1`,
    [campaign.id]
  );
  for (const s of secRows) {
    existingSecuritySet.add(`${s.woreda_id}::${s.settlement_id}`);
  }
  const existingVaccineSet = /* @__PURE__ */ new Set();
  const vacRows = await db.query(
    `SELECT vi.daily_report_id, vi.vaccine_type
     FROM vaccine_inventory vi
     JOIN daily_reports dr ON dr.id = vi.daily_report_id
     WHERE dr.campaign_id = $1`,
    [campaign.id]
  );
  for (const v of vacRows) {
    existingVaccineSet.add(`${v.daily_report_id}::${v.vaccine_type}`);
  }
  const errors = [];
  const failedRecords = [];
  const previewRows = [];
  const seenBusinessKeys = /* @__PURE__ */ new Map();
  let totalDataRows = 0;
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;
  let ambiguousRows = 0;
  let newRowsPlanned = 0;
  let updateRowsPlanned = 0;
  let skippedRowsPlanned = 0;
  let lockedConflictRows = 0;
  for (const sheet of parsed.sheets) {
    if (!wsSet.has(sheet.worksheet)) continue;
    if (sheet.isSummarySheet) {
      errors.push({
        worksheet: sheet.worksheet,
        rowNumber: 1,
        code: "SUMMARY_SHEET_EXCLUDED",
        severity: "WARNING",
        message: `Worksheet "${sheet.worksheet}" appears to be a summary/pivot rollup sheet and was excluded from row import.`
      });
      continue;
    }
    for (const row of sheet.rows) {
      if (row.rowNumber < sheet.dataStartRowNumber) continue;
      const rawZone = (row.cells[incomingMapping.zone || ""] || "").trim();
      const rawWoreda = (row.cells[incomingMapping.woreda || ""] || "").trim();
      const rawRegion = (row.cells[incomingMapping.region || ""] || "").trim();
      const rawSettlement = (row.cells[incomingMapping.settlement || ""] || "").trim();
      const firstText = `${rawRegion} ${rawZone} ${rawWoreda}`.toLowerCase();
      if (/\b(grand\s*total|sub\s*total|totals?|regional\s*total|zonal\s*total)\b/i.test(firstText) || !rawZone && !rawWoreda) {
        continue;
      }
      totalDataRows++;
      const rowIssues = [];
      if (rawRegion && !geoCache.regionNames.has(normalizeGeoKey(rawRegion))) {
        rowIssues.push(`Unknown region "${rawRegion}"`);
      }
      const canonZone = resolveCanonicalZoneName(rawZone);
      const canonWoreda = resolveCanonicalWoredaName(rawWoreda);
      let geoMatch = geoCache.woredaByKey.get(`${normalizeGeoKey(canonZone)}::${normalizeGeoKey(canonWoreda)}`);
      if (!geoMatch && !rawZone && rawWoreda) {
        const candidates = geoCache.woredaByNameOnly.get(normalizeGeoKey(canonWoreda)) || [];
        if (candidates.length === 1) geoMatch = candidates[0];
      }
      if (!geoMatch) {
        rowIssues.push(`Unrecognized Zone/Woreda "${rawZone || "(blank)"} / ${rawWoreda || "(blank)"}"`);
      }
      let settlementMatch;
      if (rawSettlement && geoMatch) {
        settlementMatch = geoCache.settlementByKey.get(`${geoMatch.id}::${normalizeGeoKey(rawSettlement)}`);
        if (!settlementMatch && datasetType === "SURVEILLANCE_SECURITY") {
          rowIssues.push(`Settlement "${rawSettlement}" not found in Woreda "${geoMatch.name}"`);
        }
      }
      if (incomingMapping.campaignYear) {
        const yrRaw = (row.cells[incomingMapping.campaignYear] || "").trim();
        if (yrRaw && Number(yrRaw) !== campaign.campaign_year) {
          rowIssues.push(`Year mismatch: row specifies ${yrRaw}, target campaign year is ${campaign.campaign_year}`);
        }
      }
      if (incomingMapping.campaignRound) {
        const rndRaw = (row.cells[incomingMapping.campaignRound] || "").trim();
        if (rndRaw) {
          const m = rndRaw.match(/(\d+)/);
          const rNum = m ? Number(m[1]) : NaN;
          if (!Number.isFinite(rNum) || rNum !== campaign.round_number) {
            rowIssues.push(`Round mismatch: row specifies "${rndRaw}", target round is Round ${campaign.round_number}`);
          }
        }
      }
      const needsDay = datasetType !== "REGIONAL_ZONAL_WOREDA_SUMMARY" && datasetType !== "SURVEILLANCE_SECURITY";
      const parsedDate = parseFlexibleDate(row.cells[incomingMapping.reportingDate || ""]);
      if (incomingMapping.reportingDate && !parsedDate.valid) {
        rowIssues.push(`Invalid reporting date "${row.cells[incomingMapping.reportingDate]}"`);
      }
      let matchedDay = parsedDate.isoDate && dayByDate.has(parsedDate.isoDate) ? dayByDate.get(parsedDate.isoDate) : void 0;
      const dayNumParsed = parseDayNumber(row.cells[incomingMapping.campaignDay || ""], sheet.detectedDayNumber);
      if (!matchedDay && dayNumParsed != null) {
        matchedDay = dayByNumber.get(dayNumParsed);
      }
      if (!matchedDay && needsDay) {
        if (dayNumParsed != null) {
          rowIssues.push(`Campaign Day ${dayNumParsed} does not exist in ${campaign.name} (total ${campaign.total_days} days)`);
        } else {
          rowIssues.push("Missing Campaign Day or valid Reporting Date");
        }
      }
      const normalizedValues = {};
      for (const field of def.fields) {
        if (["region", "zone", "woreda", "settlement", "campaignYear", "campaignRound", "campaignDay", "reportingDate"].includes(field.key)) {
          continue;
        }
        const colKey = incomingMapping[field.key];
        const rawVal = colKey ? (row.cells[colKey] ?? "").trim() : "";
        if (field.required && rawVal === "") {
          rowIssues.push(`Missing required value for "${field.label}"`);
          continue;
        }
        if (field.type === "int") {
          const parsedInt = parseNonNegInt(rawVal);
          if (!parsedInt.valid) {
            rowIssues.push(`${field.label}: ${parsedInt.error}`);
          } else if (parsedInt.provided) {
            normalizedValues[field.key] = parsedInt.value;
          }
        } else if (field.type === "date") {
          const dt = parseFlexibleDate(rawVal);
          if (!dt.valid) {
            rowIssues.push(`${field.label}: Invalid date "${rawVal}"`);
          } else if (dt.provided) {
            normalizedValues[field.key] = dt.isoDate;
          }
        } else if (field.type === "enum") {
          if (field.key === "vaccineType") {
            const vNorm = normalizeVaccineType(rawVal);
            if (rawVal && !vNorm) {
              rowIssues.push(`Invalid vaccine type "${rawVal}" (expected nOPV2, bOPV, IPV, or OTHER)`);
            } else if (vNorm) {
              normalizedValues[field.key] = vNorm;
            }
          } else if (field.key === "accessibilityStatus") {
            const aNorm = normalizeAccessibilityStatus(rawVal);
            if (rawVal && !aNorm) {
              rowIssues.push(`Invalid accessibility status "${rawVal}"`);
            } else if (aNorm) {
              normalizedValues[field.key] = aNorm;
            }
          }
        } else if (rawVal !== "") {
          normalizedValues[field.key] = rawVal;
        }
      }
      if (datasetType === "TEAM_REPORTING") {
        const dep = Number(normalizedValues.teamsDeployed ?? 0);
        const rep = Number(normalizedValues.teamsReported ?? 0);
        if (dep > 0 && rep > dep) {
          rowIssues.push(`Teams Reported (${rep}) exceeds Teams Deployed (${dep})`);
        }
      }
      if (datasetType === "VACCINE_UTILIZATION" && normalizedValues.vvmStage != null) {
        const stage = Number(normalizedValues.vvmStage);
        if (stage < 1 || stage > 4) {
          rowIssues.push(`VVM Stage must be between 1 and 4 (got ${stage})`);
        }
      }
      if (missingRequiredFields.length > 0 && totalDataRows === 1) {
        rowIssues.push(`Missing required mapped columns: ${missingRequiredFields.join(", ")}`);
      }
      const wKey = geoMatch ? String(geoMatch.id) : `UNRESOLVED:${rawZone}:${rawWoreda}`;
      const sKey = settlementMatch ? String(settlementMatch.id) : "NULL";
      const dKey = matchedDay ? String(matchedDay.id) : "NODAY";
      let businessKey = `${campaign.id}::${dKey}::${wKey}::${sKey}`;
      if (datasetType === "VACCINE_UTILIZATION") {
        businessKey = `${campaign.id}::${dKey}::${wKey}::${normalizedValues.vaccineType || "UNKNOWN"}`;
      } else if (datasetType === "REGIONAL_ZONAL_WOREDA_SUMMARY") {
        businessKey = `${campaign.id}::TARGET::${wKey}::${sKey}`;
      } else if (datasetType === "SURVEILLANCE_SECURITY" && settlementMatch && !matchedDay) {
        businessKey = `${campaign.id}::SEC::${wKey}::${settlementMatch.id}`;
      }
      if (rowIssues.length > 0) {
        invalidRows++;
        for (const msg of rowIssues) {
          errors.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            code: "ROW_VALIDATION_ERROR",
            severity: "ERROR",
            message: msg
          });
        }
        failedRecords.push({
          worksheet: sheet.worksheet,
          rowNumber: row.rowNumber,
          errors: rowIssues,
          raw: row.cells
        });
        previewRows.push({
          worksheet: sheet.worksheet,
          rowNumber: row.rowNumber,
          businessKey,
          zone: geoMatch?.zoneName || rawZone,
          woreda: geoMatch?.name || rawWoreda,
          settlement: settlementMatch?.name || rawSettlement,
          dayNumber: matchedDay ? Number(matchedDay.day_number) : dayNumParsed,
          dayLabel: matchedDay ? matchedDay.day_label : dayNumParsed ? `Day ${dayNumParsed}` : "\u2014",
          validationStatus: "INVALID",
          dbMatchStatus: "N/A",
          plannedAction: "SKIP",
          issueMessages: rowIssues,
          normalizedValues
        });
        continue;
      }
      const payloadSig = JSON.stringify(normalizedValues);
      if (seenBusinessKeys.has(businessKey)) {
        const prevSig = seenBusinessKeys.get(businessKey);
        if (prevSig === payloadSig) {
          duplicateRows++;
          skippedRowsPlanned++;
          previewRows.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            businessKey,
            zone: geoMatch.zoneName,
            woreda: geoMatch.name,
            settlement: settlementMatch?.name || rawSettlement,
            dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
            dayLabel: matchedDay ? matchedDay.day_label : "Target/Area",
            validationStatus: "DUPLICATE_IDENTICAL",
            dbMatchStatus: "EXISTING",
            plannedAction: "SKIP",
            issueMessages: ["Identical duplicate row within uploaded file (will be skipped safely)."],
            normalizedValues
          });
        } else {
          ambiguousRows++;
          errors.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            code: "AMBIGUOUS_INTRA_FILE_DUPLICATE",
            severity: "ERROR",
            message: `Conflicting duplicate record for ${geoMatch.zoneName} / ${geoMatch.name} (${matchedDay?.day_label || "Summary"}) within the same upload.`
          });
          failedRecords.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            errors: ["Conflicting duplicate key with differing values within file"],
            raw: row.cells
          });
          previewRows.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            businessKey,
            zone: geoMatch.zoneName,
            woreda: geoMatch.name,
            settlement: settlementMatch?.name || rawSettlement,
            dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
            dayLabel: matchedDay ? matchedDay.day_label : "Target/Area",
            validationStatus: "AMBIGUOUS_DUPLICATE",
            dbMatchStatus: "EXISTING",
            plannedAction: "REVIEW_REQUIRED",
            issueMessages: ["Conflicting values on duplicate key inside uploaded file \u2014 requires review."],
            normalizedValues
          });
        }
        continue;
      }
      seenBusinessKeys.set(businessKey, payloadSig);
      let dbMatchStatus = "NEW";
      if (datasetType === "REGIONAL_ZONAL_WOREDA_SUMMARY") {
        if (existingTargetsSet.has(`${geoMatch.id}::${settlementMatch ? settlementMatch.id : "NULL"}`)) {
          dbMatchStatus = "EXISTING";
        }
      } else if (datasetType === "SURVEILLANCE_SECURITY" && settlementMatch && !matchedDay) {
        if (existingSecuritySet.has(`${geoMatch.id}::${settlementMatch.id}`)) {
          dbMatchStatus = "EXISTING";
        }
      } else if (matchedDay) {
        const dr = existingDailyMap.get(`${matchedDay.id}::${geoMatch.id}::${settlementMatch ? settlementMatch.id : "NULL"}`);
        if (dr) {
          if (dr.is_locked) {
            dbMatchStatus = "LOCKED_CONFLICT";
          } else if (datasetType === "VACCINE_UTILIZATION") {
            dbMatchStatus = existingVaccineSet.has(`${dr.id}::${normalizedValues.vaccineType}`) ? "EXISTING" : "NEW";
          } else {
            dbMatchStatus = "EXISTING";
          }
        }
      }
      let plannedAction = "INSERT";
      if (dbMatchStatus === "LOCKED_CONFLICT") {
        plannedAction = "SKIP";
        lockedConflictRows++;
        skippedRowsPlanned++;
      } else if (dbMatchStatus === "NEW") {
        if (conflictMode === "UPDATE_EXISTING") {
          plannedAction = "SKIP";
          skippedRowsPlanned++;
        } else {
          plannedAction = "INSERT";
          newRowsPlanned++;
        }
      } else {
        if (conflictMode === "INSERT_NEW") {
          plannedAction = "SKIP";
          skippedRowsPlanned++;
        } else {
          plannedAction = "UPDATE";
          updateRowsPlanned++;
        }
      }
      validRows++;
      previewRows.push({
        worksheet: sheet.worksheet,
        rowNumber: row.rowNumber,
        businessKey,
        zone: geoMatch.zoneName,
        woreda: geoMatch.name,
        settlement: settlementMatch?.name || rawSettlement,
        dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
        dayLabel: matchedDay ? matchedDay.day_label : "Target/Area",
        validationStatus: "VALID",
        dbMatchStatus,
        plannedAction,
        issueMessages: dbMatchStatus === "LOCKED_CONFLICT" ? ["Target daily report is approved/locked and will be preserved without overwrite."] : [],
        normalizedValues
      });
    }
  }
  const syncStatus = validRows > 0 && invalidRows === 0 && ambiguousRows === 0 && missingRequiredFields.length === 0 ? "READY_TO_IMPORT" : "VALIDATION_COMPLETED";
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const validationSummary = {
    conflictMode,
    targetReportStatus,
    unrecognizedColumns,
    missingRequiredFields,
    counts: {
      totalRows: totalDataRows,
      validRows,
      invalidRows,
      duplicateRows,
      ambiguousRows,
      newRowsPlanned,
      updateRowsPlanned,
      skippedRowsPlanned,
      lockedConflictRows
    }
  };
  await db.execute(
    `UPDATE excel_sync_jobs SET
      campaign_id = $1,
      campaign_year = $2,
      round_number = $3,
      dataset_type = $4,
      sync_status = $5,
      conflict_mode = $6,
      target_report_status = $7,
      selected_worksheets_json = $8,
      mapping_json = $9,
      validation_summary_json = $10,
      validation_errors_json = $11,
      failed_records_json = $12,
      total_rows = $13,
      valid_rows = $14,
      invalid_rows = $15,
      duplicate_rows = $16,
      ambiguous_rows = $17,
      new_rows_planned = $18,
      update_rows_planned = $19,
      validated_at = $20
     WHERE id = $21`,
    [
      campaign.id,
      campaign.campaign_year,
      campaign.round_number,
      datasetType,
      syncStatus,
      conflictMode,
      targetReportStatus,
      JSON.stringify(Array.from(wsSet)),
      JSON.stringify(incomingMapping),
      JSON.stringify(validationSummary),
      JSON.stringify(errors.slice(0, 1e3)),
      JSON.stringify(failedRecords.slice(0, 1e3)),
      totalDataRows,
      validRows,
      invalidRows,
      duplicateRows,
      ambiguousRows,
      newRowsPlanned,
      updateRowsPlanned,
      now,
      opts.jobId
    ]
  );
  return {
    jobId: opts.jobId,
    syncStatus,
    datasetType,
    campaign,
    conflictMode,
    targetReportStatus,
    selectedWorksheets: Array.from(wsSet),
    mapping: incomingMapping,
    unrecognizedColumns,
    missingRequiredFields,
    counts: validationSummary.counts,
    errors,
    previewRows
  };
}
var SyncJournaler = class {
  constructor(tx, jobId) {
    this.seq = 0;
    this.tx = tx;
    this.jobId = jobId;
  }
  async insertAndJournal(targetTable, insertSql, params) {
    const id = await this.tx.insertReturningId(insertSql, params);
    const afterRow = await this.tx.queryOne(`SELECT * FROM ${targetTable} WHERE id = $1`, [id]);
    this.seq += 1;
    await this.tx.execute(
      `INSERT INTO excel_sync_changes (sync_job_id, seq_order, target_table, record_id, operation, before_row_json, after_row_json)
       VALUES ($1, $2, $3, $4, 'INSERT', NULL, $5)`,
      [this.jobId, this.seq, targetTable, id, JSON.stringify(afterRow || { id })]
    );
    return id;
  }
  async updateAndJournal(targetTable, existingRow, updateSql, params) {
    const id = Number(existingRow.id);
    await this.tx.execute(updateSql, params);
    const afterRow = await this.tx.queryOne(`SELECT * FROM ${targetTable} WHERE id = $1`, [id]);
    this.seq += 1;
    await this.tx.execute(
      `INSERT INTO excel_sync_changes (sync_job_id, seq_order, target_table, record_id, operation, before_row_json, after_row_json)
       VALUES ($1, $2, $3, $4, 'UPDATE', $5, $6)`,
      [this.jobId, this.seq, targetTable, id, JSON.stringify(existingRow), JSON.stringify(afterRow || { id })]
    );
  }
};
function nonBlankVal(incoming, existing) {
  if (incoming === void 0 || incoming === null || incoming === "") return existing;
  return incoming;
}
async function confirmExcelSyncJob(db, opts) {
  const job = await db.queryOne(`SELECT * FROM excel_sync_jobs WHERE id = $1`, [opts.jobId]);
  if (!job) throw new Error("Sync job not found.");
  if (["IMPORTING", "SUCCESSFULLY_SYNCHRONIZED", "PARTIALLY_SYNCHRONIZED"].includes(String(job.sync_status))) {
    throw new Error(`Sync job is already in status ${job.sync_status}.`);
  }
  const revalidated = await validateSyncJob(db, {
    jobId: opts.jobId,
    conflictMode: opts.conflictMode,
    targetReportStatus: opts.targetReportStatus
  });
  if ((revalidated.counts.invalidRows > 0 || revalidated.counts.ambiguousRows > 0) && !opts.allowPartialWithErrors) {
    throw new Error(
      `Validation found ${revalidated.counts.invalidRows} invalid row(s) and ${revalidated.counts.ambiguousRows} ambiguous duplicate(s). Review errors and explicitly confirm excluding invalid rows to proceed.`
    );
  }
  const campaign = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [revalidated.campaign.id]);
  if (!campaign) throw new Error("Target campaign missing.");
  const geoCache = await loadGeoCache(db);
  const days = await db.query(
    `SELECT id, day_number, campaign_date FROM campaign_days WHERE campaign_id = $1`,
    [campaign.id]
  );
  const dayByNumber = new Map(days.map((d) => [Number(d.day_number), d]));
  const backup = await createSnapshotFile(
    db,
    opts.actorId,
    opts.actorUsername,
    "PRE_EXCEL_IMPORT",
    `Automatic pre-import safety checkpoint before Excel Sync Job #${opts.jobId} (${job.file_name})`
  );
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.execute(
    `UPDATE excel_sync_jobs SET
      sync_status = 'IMPORTING',
      pre_import_backup_id = $1,
      pre_import_backup_file = $2,
      confirmed_by = $3,
      confirmed_at = $4
     WHERE id = $5`,
    [backup.id, backup.fileName, opts.actorId, now, opts.jobId]
  );
  let insertedRows = 0;
  let updatedRows = 0;
  let skippedRows = 0;
  let failedRows = 0;
  try {
    await db.transaction(async (tx) => {
      const journal = new SyncJournaler(tx, opts.jobId);
      const conflictMode = revalidated.conflictMode;
      const targetStatus = revalidated.targetReportStatus;
      const ensureDailyReport = async (cDayId, woredaId, settlementId, remarks) => {
        const existing = await tx.queryOne(
          settlementId == null ? `SELECT * FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL` : `SELECT * FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id = $4`,
          settlementId == null ? [campaign.id, cDayId, woredaId] : [campaign.id, cDayId, woredaId, settlementId]
        );
        if (existing) {
          if (Number(existing.is_locked) === 1) {
            return { reportId: Number(existing.id), isLocked: true, created: false, updated: false };
          }
          if (conflictMode === "INSERT_NEW") {
            return { reportId: Number(existing.id), isLocked: false, created: false, updated: false };
          }
          const nextRemarks = nonBlankVal(remarks, existing.remarks);
          const approvedBy2 = targetStatus === "APPROVED" ? opts.actorId : existing.approved_by;
          const approvedAt2 = targetStatus === "APPROVED" ? now : existing.approved_at;
          const nextSubmittedBy = targetStatus === "APPROVED" ? null : existing.submitted_by ?? null;
          await journal.updateAndJournal(
            "daily_reports",
            existing,
            `UPDATE daily_reports SET status = $1, remarks = $2, approved_by = $3, approved_at = $4, submitted_by = $5, version_number = version_number + 1, updated_at = $6 WHERE id = $7`,
            [targetStatus, nextRemarks, approvedBy2 ?? null, approvedAt2 ?? null, nextSubmittedBy, now, Number(existing.id)]
          );
          return { reportId: Number(existing.id), isLocked: false, created: false, updated: true };
        }
        if (conflictMode === "UPDATE_EXISTING") {
          return { reportId: 0, isLocked: false, created: false, updated: false };
        }
        const reportScope = settlementId != null ? "SETTLEMENT_SECURITY" : "WOREDA";
        const submittedBy = targetStatus === "SUBMITTED" ? opts.actorId : null;
        const submittedAt = targetStatus === "SUBMITTED" ? now : null;
        const approvedBy = targetStatus === "APPROVED" ? opts.actorId : null;
        const approvedAt = targetStatus === "APPROVED" ? now : null;
        const reportId = await journal.insertAndJournal(
          "daily_reports",
          `INSERT INTO daily_reports (
            campaign_id, campaign_day_id, woreda_id, settlement_id, report_scope, status,
            remarks, created_by, submitted_by, submitted_at, approved_by, approved_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            campaign.id,
            cDayId,
            woredaId,
            settlementId,
            reportScope,
            targetStatus,
            remarks,
            opts.actorId,
            submittedBy,
            submittedAt,
            approvedBy,
            approvedAt,
            now
          ]
        );
        return { reportId, isLocked: false, created: true, updated: false };
      };
      const upsertTarget = async (woredaId, settlementId, vals) => {
        const planned = vals.plannedTarget != null ? Number(vals.plannedTarget) : null;
        if (planned == null && vals.target0_11m == null && vals.target12_59m == null && vals.target60_120m == null) {
          return "SKIPPED";
        }
        const existing = await tx.queryOne(
          settlementId == null ? `SELECT * FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id IS NULL` : `SELECT * FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id = $3`,
          settlementId == null ? [campaign.id, woredaId] : [campaign.id, woredaId, settlementId]
        );
        if (existing) {
          if (conflictMode === "INSERT_NEW") return "SKIPPED";
          await journal.updateAndJournal(
            "campaign_targets",
            existing,
            `UPDATE campaign_targets SET
              total_planned_target = $1,
              target_0_11m = $2,
              target_12_59m = $3,
              target_60_120m = $4,
              daily_target_override = $5,
              updated_at = $6
             WHERE id = $7`,
            [
              nonBlankVal(planned, existing.total_planned_target),
              nonBlankVal(vals.target0_11m, existing.target_0_11m),
              nonBlankVal(vals.target12_59m, existing.target_12_59m),
              nonBlankVal(vals.target60_120m, existing.target_60_120m),
              nonBlankVal(vals.dailyTargetOverride, existing.daily_target_override),
              now,
              Number(existing.id)
            ]
          );
          return "UPDATED";
        }
        if (conflictMode === "UPDATE_EXISTING") return "SKIPPED";
        await journal.insertAndJournal(
          "campaign_targets",
          `INSERT INTO campaign_targets (
            campaign_id, woreda_id, settlement_id, total_planned_target,
            target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            campaign.id,
            woredaId,
            settlementId,
            planned ?? 0,
            vals.target0_11m ?? null,
            vals.target12_59m ?? null,
            vals.target60_120m ?? null,
            vals.dailyTargetOverride ?? null,
            opts.actorId,
            now
          ]
        );
        return "INSERTED";
      };
      for (const row of revalidated.previewRows) {
        if (row.validationStatus !== "VALID") {
          if (row.validationStatus === "DUPLICATE_IDENTICAL") skippedRows++;
          else failedRows++;
          continue;
        }
        if (row.plannedAction === "SKIP") {
          skippedRows++;
          continue;
        }
        const geo = geoCache.woredaByKey.get(`${normalizeGeoKey(row.zone)}::${normalizeGeoKey(row.woreda)}`);
        if (!geo) {
          failedRows++;
          continue;
        }
        const settlementMatch = row.settlement ? geoCache.settlementByKey.get(`${geo.id}::${normalizeGeoKey(row.settlement)}`) : void 0;
        const settlementId = settlementMatch ? settlementMatch.id : null;
        const v = row.normalizedValues;
        const ds = revalidated.datasetType;
        if (ds === "REGIONAL_ZONAL_WOREDA_SUMMARY") {
          const outcome = await upsertTarget(geo.id, settlementId, v);
          if (outcome === "INSERTED") insertedRows++;
          else if (outcome === "UPDATED") updatedRows++;
          else skippedRows++;
          continue;
        }
        if (ds === "SURVEILLANCE_SECURITY" && settlementId && (v.accessibilityStatus != null || v.unreachedPopulation != null)) {
          const existingSec = await tx.queryOne(
            `SELECT * FROM security_affected_areas WHERE campaign_id = $1 AND settlement_id = $2`,
            [campaign.id, settlementId]
          );
          if (existingSec) {
            if (conflictMode !== "INSERT_NEW") {
              await journal.updateAndJournal(
                "security_affected_areas",
                existingSec,
                `UPDATE security_affected_areas SET
                  accessibility_status = $1,
                  unreached_population = $2,
                  security_classification = $3,
                  responsible_officer_name = $4,
                  operational_remarks = $5,
                  last_status_update = $6,
                  updated_at = $6
                 WHERE id = $7`,
                [
                  nonBlankVal(v.accessibilityStatus, existingSec.accessibility_status),
                  nonBlankVal(v.unreachedPopulation, existingSec.unreached_population),
                  nonBlankVal(v.securityClassification, existingSec.security_classification),
                  nonBlankVal(v.responsibleOfficer, existingSec.responsible_officer_name),
                  nonBlankVal(v.followUpNotes, existingSec.operational_remarks),
                  now,
                  Number(existingSec.id)
                ]
              );
              updatedRows++;
            } else {
              skippedRows++;
            }
          } else if (conflictMode !== "UPDATE_EXISTING") {
            await journal.insertAndJournal(
              "security_affected_areas",
              `INSERT INTO security_affected_areas (
                campaign_id, woreda_id, settlement_id, security_classification, accessibility_status,
                unreached_population, responsible_officer_name, operational_remarks, last_status_update, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
              [
                campaign.id,
                geo.id,
                settlementId,
                v.securityClassification || "CONFLICT_AFFECTED",
                v.accessibilityStatus || "UNDER_ASSESSMENT",
                Number(v.unreachedPopulation ?? 0),
                v.responsibleOfficer ?? null,
                v.followUpNotes ?? null,
                now
              ]
            );
            insertedRows++;
          } else {
            skippedRows++;
          }
          if (!row.dayNumber) continue;
        }
        const cDay = row.dayNumber ? dayByNumber.get(row.dayNumber) : void 0;
        if (!cDay) {
          skippedRows++;
          continue;
        }
        if ((ds === "COMBINED_DAILY_WORKBOOK" || ds === "VACCINATION_COVERAGE") && v.plannedTarget != null && Number(v.plannedTarget) > 0) {
          await upsertTarget(geo.id, settlementId, v);
        }
        const drOutcome = await ensureDailyReport(
          cDay.id,
          geo.id,
          settlementId,
          v.remarks || v.followUpNotes || null
        );
        if (drOutcome.isLocked || drOutcome.reportId === 0) {
          skippedRows++;
          continue;
        }
        const reportId = drOutcome.reportId;
        let rowOperation = drOutcome.created ? "INSERT" : "UPDATE";
        if (ds === "COMBINED_DAILY_WORKBOOK" || ds === "VACCINATION_COVERAGE") {
          const exVac = await tx.queryOne(
            `SELECT * FROM vaccination_records WHERE daily_report_id = $1`,
            [reportId]
          );
          const a0v = Number(nonBlankVal(v.age0_11VaccBefore, exVac?.age_0_11m_vaccinated_before ?? 0));
          const a0u = Number(nonBlankVal(v.age0_11NotVaccBefore, exVac?.age_0_11m_not_vaccinated_before ?? 0));
          const a12v = Number(nonBlankVal(v.age12_59VaccBefore, exVac?.age_12_59m_vaccinated_before ?? 0));
          const a12u = Number(nonBlankVal(v.age12_59NotVaccBefore, exVac?.age_12_59m_not_vaccinated_before ?? 0));
          const a60v = Number(nonBlankVal(v.age60_120VaccBefore, exVac?.age_60_120m_vaccinated_before ?? 0));
          const a60u = Number(nonBlankVal(v.age60_120NotVaccBefore, exVac?.age_60_120m_not_vaccinated_before ?? 0));
          if (exVac) {
            await journal.updateAndJournal(
              "vaccination_records",
              exVac,
              `UPDATE vaccination_records SET
                age_0_11m_vaccinated_before = $1, age_0_11m_not_vaccinated_before = $2,
                age_12_59m_vaccinated_before = $3, age_12_59m_not_vaccinated_before = $4,
                age_60_120m_vaccinated_before = $5, age_60_120m_not_vaccinated_before = $6,
                updated_at = $7
               WHERE id = $8`,
              [a0v, a0u, a12v, a12u, a60v, a60u, now, Number(exVac.id)]
            );
          } else {
            await journal.insertAndJournal(
              "vaccination_records",
              `INSERT INTO vaccination_records (
                daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
                age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
                age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [reportId, a0v, a0u, a12v, a12u, a60v, a60u, now]
            );
          }
        }
        if (ds === "COMBINED_DAILY_WORKBOOK") {
          const vacRec = await tx.queryOne(`SELECT * FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
          const adminDoses = vacRec ? Number(vacRec.age_0_11m_vaccinated_before) + Number(vacRec.age_0_11m_not_vaccinated_before) + Number(vacRec.age_12_59m_vaccinated_before) + Number(vacRec.age_12_59m_not_vaccinated_before) + (campaign.include_60_120m_in_total ? Number(vacRec.age_60_120m_vaccinated_before) + Number(vacRec.age_60_120m_not_vaccinated_before) : 0) : 0;
          for (const spec of [
            {
              vType: "nOPV2",
              dPerVial: campaign.nopv2_doses_per_vial,
              rec: v.nopv2Rec,
              used: v.nopv2Used,
              part: v.nopv2Part,
              retG: v.nopv2RetGood,
              brk: v.nopv2Broken,
              bad: v.nopv2BadVvm,
              lost: v.nopv2Lost
            },
            {
              vType: "bOPV",
              dPerVial: campaign.bopv_doses_per_vial,
              rec: v.bopvRec,
              used: v.bopvUsed,
              part: v.bopvPart,
              retG: v.bopvRetGood,
              brk: v.bopvBroken,
              bad: v.bopvBadVvm,
              lost: v.bopvLost
            }
          ]) {
            const exInv = await tx.queryOne(
              `SELECT * FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
              [reportId, spec.vType]
            );
            const rRec = Number(nonBlankVal(spec.rec, exInv?.vials_received ?? 0));
            const rUsed = Number(nonBlankVal(spec.used, exInv?.vials_used ?? 0));
            const rPart = Number(nonBlankVal(spec.part, exInv?.vials_partially_used ?? 0));
            const rRetG = Number(nonBlankVal(spec.retG, exInv?.vials_returned_unused_good ?? 0));
            const rBrk = Number(nonBlankVal(spec.brk, exInv?.vials_broken ?? 0));
            const rBad = Number(nonBlankVal(spec.bad, exInv?.vials_returned_bad_vvm ?? 0));
            const rLost = Number(nonBlankVal(spec.lost, exInv?.vials_lost ?? 0));
            const closing = Number(exInv?.vials_opening ?? 0) + rRec - rUsed - rPart - rRetG - rBrk - rBad - rLost;
            const wastage = computeWastageRatePct(
              { vials_used: rUsed, vials_partially_used: rPart, vials_broken: rBrk, vials_returned_bad_vvm: rBad, vials_lost: rLost },
              spec.dPerVial,
              adminDoses,
              Boolean(campaign.include_lost_in_wastage)
            );
            if (exInv) {
              await journal.updateAndJournal(
                "vaccine_inventory",
                exInv,
                `UPDATE vaccine_inventory SET
                  vials_received = $1, vials_used = $2, vials_partially_used = $3, vials_returned_unused_good = $4,
                  vials_broken = $5, vials_returned_bad_vvm = $6, vials_lost = $7, vials_closing = $8,
                  computed_wastage_rate_pct = $9, discrepancy_flag = $10, updated_at = $11
                 WHERE id = $12`,
                [rRec, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now, Number(exInv.id)]
              );
            } else {
              await journal.insertAndJournal(
                "vaccine_inventory",
                `INSERT INTO vaccine_inventory (
                  daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
                  vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
                  vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
                ) VALUES ($1,$2,$3,0,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [reportId, spec.vType, spec.dPerVial, rRec, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now]
              );
            }
          }
          for (const [aType, countVal] of [
            ["AFP", v.afpCount],
            ["AEFI", v.aefiCount]
          ]) {
            if (countVal == null) continue;
            const exAlert = await tx.queryOne(
              `SELECT * FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
              [reportId, aType]
            );
            if (exAlert) {
              await journal.updateAndJournal(
                "surveillance_alerts",
                exAlert,
                `UPDATE surveillance_alerts SET alert_count = $1, updated_at = $2 WHERE id = $3`,
                [Number(countVal), now, Number(exAlert.id)]
              );
            } else {
              await journal.insertAndJournal(
                "surveillance_alerts",
                `INSERT INTO surveillance_alerts (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type,
                  alert_count, reporting_date, status, created_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, aType, Number(countVal), cDay.campaign_date, opts.actorId, now]
              );
            }
          }
          if (v.zdIdentified != null || v.zdVaccinated != null) {
            const exZd = await tx.queryOne(
              `SELECT * FROM zero_dose_records WHERE daily_report_id = $1`,
              [reportId]
            );
            const idCnt = Number(nonBlankVal(v.zdIdentified, exZd?.identified_count ?? 0));
            const vacCnt = Number(nonBlankVal(v.zdVaccinated, exZd?.vaccinated_count ?? 0));
            if (exZd) {
              await journal.updateAndJournal(
                "zero_dose_records",
                exZd,
                `UPDATE zero_dose_records SET identified_count = $1, linked_count = $1, vaccinated_count = $2, updated_at = $3 WHERE id = $4`,
                [idCnt, vacCnt, now, Number(exZd.id)]
              );
            } else {
              await journal.insertAndJournal(
                "zero_dose_records",
                `INSERT INTO zero_dose_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, vacCnt, opts.actorId, now]
              );
            }
          }
          if (v.uvIdentified != null || v.uvVaccinated != null) {
            const exUv = await tx.queryOne(
              `SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`,
              [reportId]
            );
            const idCnt = Number(nonBlankVal(v.uvIdentified, exUv?.identified_count ?? 0));
            const vacCnt = Number(nonBlankVal(v.uvVaccinated, exUv?.vaccinated_count ?? 0));
            if (exUv) {
              await journal.updateAndJournal(
                "under_vaccinated_records",
                exUv,
                `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $1, vaccinated_count = $2, updated_at = $3 WHERE id = $4`,
                [idCnt, vacCnt, now, Number(exUv.id)]
              );
            } else {
              await journal.insertAndJournal(
                "under_vaccinated_records",
                `INSERT INTO under_vaccinated_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, vacCnt, opts.actorId, now]
              );
            }
          }
          if (v.teamsPlanned != null || v.teamsReported != null) {
            const exTeam = await tx.queryOne(
              `SELECT * FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
              [campaign.id, cDay.id, geo.id]
            );
            const dep = Number(nonBlankVal(v.teamsPlanned, exTeam?.teams_deployed ?? 0));
            const rep = Number(nonBlankVal(v.teamsReported, exTeam?.teams_reported ?? 0));
            if (exTeam) {
              await journal.updateAndJournal(
                "vaccination_teams",
                exTeam,
                `UPDATE vaccination_teams SET teams_deployed = $1, teams_expected_to_report = $1, teams_reported = $2, updated_at = $3 WHERE id = $4`,
                [dep, rep, now, Number(exTeam.id)]
              );
            } else {
              await journal.insertAndJournal(
                "vaccination_teams",
                `INSERT INTO vaccination_teams (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id,
                  teams_deployed, teams_expected_to_report, teams_reported, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7)`,
                [reportId, campaign.id, cDay.id, geo.id, dep, rep, now]
              );
            }
          }
          if (v.hhVisited != null || v.groupDisc != null || v.homeIpc != null) {
            const exSm = await tx.queryOne(
              `SELECT * FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
              [campaign.id, cDay.id, geo.id]
            );
            const hh = Number(nonBlankVal(v.hhVisited, exSm?.households_visited ?? 0));
            const gd = Number(nonBlankVal(v.groupDisc, exSm?.caregivers_group_discussions ?? 0));
            const ipc = Number(nonBlankVal(v.homeIpc, exSm?.caregivers_home_ipc ?? 0));
            if (exSm) {
              await journal.updateAndJournal(
                "social_mobilization_records",
                exSm,
                `UPDATE social_mobilization_records SET households_visited = $1, caregivers_group_discussions = $2, caregivers_home_ipc = $3, updated_at = $4 WHERE id = $5`,
                [hh, gd, ipc, now, Number(exSm.id)]
              );
            } else {
              await journal.insertAndJournal(
                "social_mobilization_records",
                `INSERT INTO social_mobilization_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id,
                  households_visited, caregivers_group_discussions, caregivers_home_ipc, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [reportId, campaign.id, cDay.id, geo.id, hh, gd, ipc, now]
              );
            }
          }
        } else if (ds === "TEAM_REPORTING") {
          const exTeam = await tx.queryOne(
            `SELECT * FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
            [campaign.id, cDay.id, geo.id]
          );
          const dep = Number(nonBlankVal(v.teamsDeployed, exTeam?.teams_deployed ?? 0));
          const exp = Number(nonBlankVal(v.teamsExpected, exTeam?.teams_expected_to_report ?? dep));
          const rep = Number(nonBlankVal(v.teamsReported, exTeam?.teams_reported ?? 0));
          const gNote = nonBlankVal(v.geoNote, exTeam?.geographical_assignment_note);
          const pNote = nonBlankVal(v.performanceNotes, exTeam?.performance_notes);
          if (exTeam) {
            await journal.updateAndJournal(
              "vaccination_teams",
              exTeam,
              `UPDATE vaccination_teams SET teams_deployed = $1, teams_expected_to_report = $2, teams_reported = $3, geographical_assignment_note = $4, performance_notes = $5, updated_at = $6 WHERE id = $7`,
              [dep, exp, rep, gNote, pNote, now, Number(exTeam.id)]
            );
            rowOperation = "UPDATE";
          } else {
            await journal.insertAndJournal(
              "vaccination_teams",
              `INSERT INTO vaccination_teams (
                daily_report_id, campaign_id, campaign_day_id, woreda_id,
                teams_deployed, teams_expected_to_report, teams_reported, geographical_assignment_note, performance_notes, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [reportId, campaign.id, cDay.id, geo.id, dep, exp, rep, gNote, pNote, now]
            );
          }
        } else if (ds === "VACCINE_UTILIZATION") {
          const vType = String(v.vaccineType || "nOPV2");
          const dPerVial = vType === "nOPV2" ? campaign.nopv2_doses_per_vial : campaign.bopv_doses_per_vial;
          const exInv = await tx.queryOne(
            `SELECT * FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
            [reportId, vType]
          );
          const rOpen = Number(nonBlankVal(v.vialsOpening, exInv?.vials_opening ?? 0));
          const rRec = Number(nonBlankVal(v.vialsReceived, exInv?.vials_received ?? 0));
          const rDist = Number(nonBlankVal(v.vialsDistributed, exInv?.vials_distributed ?? 0));
          const rUsed = Number(nonBlankVal(v.vialsUsed, exInv?.vials_used ?? 0));
          const rPart = Number(nonBlankVal(v.vialsPartiallyUsed, exInv?.vials_partially_used ?? 0));
          const rRetG = Number(nonBlankVal(v.vialsReturnedGood, exInv?.vials_returned_unused_good ?? 0));
          const rBrk = Number(nonBlankVal(v.vialsBroken, exInv?.vials_broken ?? 0));
          const rBad = Number(nonBlankVal(v.vialsBadVvm, exInv?.vials_returned_bad_vvm ?? 0));
          const rLost = Number(nonBlankVal(v.vialsLost, exInv?.vials_lost ?? 0));
          const closing = rOpen + rRec - rDist - rUsed - rPart - rRetG - rBrk - rBad - rLost;
          const wastage = computeWastageRatePct(
            { vials_used: rUsed, vials_partially_used: rPart, vials_broken: rBrk, vials_returned_bad_vvm: rBad, vials_lost: rLost },
            dPerVial,
            0,
            Boolean(campaign.include_lost_in_wastage)
          );
          if (exInv) {
            await journal.updateAndJournal(
              "vaccine_inventory",
              exInv,
              `UPDATE vaccine_inventory SET
                vials_opening = $1, vials_received = $2, vials_distributed = $3, vials_used = $4,
                vials_partially_used = $5, vials_returned_unused_good = $6, vials_broken = $7,
                vials_returned_bad_vvm = $8, vials_lost = $9, vials_closing = $10,
                computed_wastage_rate_pct = $11, discrepancy_flag = $12, updated_at = $13
               WHERE id = $14`,
              [rOpen, rRec, rDist, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now, Number(exInv.id)]
            );
            rowOperation = "UPDATE";
          } else {
            await journal.insertAndJournal(
              "vaccine_inventory",
              `INSERT INTO vaccine_inventory (
                daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
                vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
                vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [reportId, vType, dPerVial, rOpen, rRec, rDist, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now]
            );
          }
          if (rUsed > 0 || rRec > 0) {
            await journal.insertAndJournal(
              "vaccine_transactions",
              `INSERT INTO vaccine_transactions (
                campaign_id, campaign_day_id, woreda_id, vaccine_type, txn_type, vials_delta,
                batch_number, expiry_date, vvm_stage, reference_note, recorded_by
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [
                campaign.id,
                cDay.id,
                geo.id,
                vType,
                rRec > 0 ? "RECEIVED" : "USED",
                rRec > 0 ? rRec : -rUsed,
                v.batchNumber ?? null,
                v.expiryDate ?? null,
                v.vvmStage != null ? Number(v.vvmStage) : null,
                v.referenceNote || `Excel Sync Job #${opts.jobId}`,
                opts.actorId
              ]
            );
          }
        } else if (ds === "ZERO_DOSE_MISSED") {
          if (v.zdIdentified != null || v.zdVaccinated != null || v.zdLinked != null) {
            const exZd = await tx.queryOne(`SELECT * FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
            const idCnt = Number(nonBlankVal(v.zdIdentified, exZd?.identified_count ?? 0));
            const lnkCnt = Number(nonBlankVal(v.zdLinked, exZd?.linked_count ?? idCnt));
            const vacCnt = Number(nonBlankVal(v.zdVaccinated, exZd?.vaccinated_count ?? 0));
            if (exZd) {
              await journal.updateAndJournal(
                "zero_dose_records",
                exZd,
                `UPDATE zero_dose_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, unique_child_code = $4, follow_up_notes = $5, updated_at = $6 WHERE id = $7`,
                [idCnt, lnkCnt, vacCnt, nonBlankVal(v.uniqueChildCode, exZd.unique_child_code), nonBlankVal(v.followUpNotes, exZd.follow_up_notes), now, Number(exZd.id)]
              );
              rowOperation = "UPDATE";
            } else {
              await journal.insertAndJournal(
                "zero_dose_records",
                `INSERT INTO zero_dose_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, unique_child_code, follow_up_notes, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, lnkCnt, vacCnt, v.uniqueChildCode ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
          if (v.uvIdentified != null || v.uvVaccinated != null || v.uvLinked != null) {
            const exUv = await tx.queryOne(`SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
            const idCnt = Number(nonBlankVal(v.uvIdentified, exUv?.identified_count ?? 0));
            const lnkCnt = Number(nonBlankVal(v.uvLinked, exUv?.linked_count ?? idCnt));
            const vacCnt = Number(nonBlankVal(v.uvVaccinated, exUv?.vaccinated_count ?? 0));
            if (exUv) {
              await journal.updateAndJournal(
                "under_vaccinated_records",
                exUv,
                `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, unique_child_code = $4, follow_up_notes = $5, updated_at = $6 WHERE id = $7`,
                [idCnt, lnkCnt, vacCnt, nonBlankVal(v.uniqueChildCode, exUv.unique_child_code), nonBlankVal(v.followUpNotes, exUv.follow_up_notes), now, Number(exUv.id)]
              );
              rowOperation = "UPDATE";
            } else {
              await journal.insertAndJournal(
                "under_vaccinated_records",
                `INSERT INTO under_vaccinated_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, unique_child_code, follow_up_notes, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, lnkCnt, vacCnt, v.uniqueChildCode ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
        } else if (ds === "SURVEILLANCE_SECURITY") {
          for (const [aType, countVal] of [
            ["AFP", v.afpCount],
            ["AEFI", v.aefiCount]
          ]) {
            if (countVal == null) continue;
            const exAlert = await tx.queryOne(
              `SELECT * FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
              [reportId, aType]
            );
            if (exAlert) {
              await journal.updateAndJournal(
                "surveillance_alerts",
                exAlert,
                `UPDATE surveillance_alerts SET alert_count = $1, responsible_officer_name = $2, follow_up_notes = $3, updated_at = $4 WHERE id = $5`,
                [Number(countVal), nonBlankVal(v.responsibleOfficer, exAlert.responsible_officer_name), nonBlankVal(v.followUpNotes, exAlert.follow_up_notes), now, Number(exAlert.id)]
              );
              rowOperation = "UPDATE";
            } else {
              await journal.insertAndJournal(
                "surveillance_alerts",
                `INSERT INTO surveillance_alerts (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type,
                  alert_count, reporting_date, status, responsible_officer_name, follow_up_notes, created_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, aType, Number(countVal), cDay.campaign_date, v.responsibleOfficer ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
        }
        if (rowOperation === "INSERT") insertedRows++;
        else updatedRows++;
      }
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Database synchronization failed.";
    await db.execute(
      `UPDATE excel_sync_jobs SET sync_status = 'FAILED', error_message = $1, completed_at = $2 WHERE id = $3`,
      [errMsg, (/* @__PURE__ */ new Date()).toISOString(), opts.jobId]
    );
    throw err;
  }
  const finalStatus = failedRows > 0 || revalidated.counts.invalidRows > 0 || revalidated.counts.ambiguousRows > 0 ? insertedRows + updatedRows > 0 ? "PARTIALLY_SYNCHRONIZED" : "FAILED" : "SUCCESSFULLY_SYNCHRONIZED";
  await db.execute(
    `UPDATE excel_sync_jobs SET
      sync_status = $1,
      inserted_rows = $2,
      updated_rows = $3,
      skipped_rows = $4,
      failed_rows = $5,
      completed_at = $6
     WHERE id = $7`,
    [finalStatus, insertedRows, updatedRows, skippedRows, failedRows, (/* @__PURE__ */ new Date()).toISOString(), opts.jobId]
  );
  return {
    jobId: opts.jobId,
    syncStatus: finalStatus,
    insertedRows,
    updatedRows,
    skippedRows,
    failedRows,
    preImportBackupFile: backup.fileName
  };
}
var ALLOWED_JOURNAL_TABLES = /* @__PURE__ */ new Set([
  "campaign_targets",
  "daily_reports",
  "vaccination_records",
  "vaccine_inventory",
  "vaccine_transactions",
  "surveillance_alerts",
  "security_affected_areas",
  "zero_dose_records",
  "under_vaccinated_records",
  "vaccination_teams",
  "social_mobilization_records"
]);
async function rollbackExcelSyncJob(db, opts) {
  const job = await db.queryOne(
    `SELECT id, sync_status FROM excel_sync_jobs WHERE id = $1`,
    [opts.jobId]
  );
  if (!job) throw new Error("Sync job not found.");
  if (job.sync_status === "ROLLED_BACK") {
    throw new Error("This synchronization job has already been rolled back.");
  }
  if (!["SUCCESSFULLY_SYNCHRONIZED", "PARTIALLY_SYNCHRONIZED"].includes(job.sync_status)) {
    throw new Error(`Cannot rollback sync job in status ${job.sync_status}.`);
  }
  const changes = await db.query(
    `SELECT id, target_table, record_id, operation, before_row_json
     FROM excel_sync_changes
     WHERE sync_job_id = $1 AND rolled_back = 0
     ORDER BY seq_order DESC, id DESC`,
    [opts.jobId]
  );
  let revertedInserts = 0;
  let revertedUpdates = 0;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  await db.transaction(async (tx) => {
    for (const ch of changes) {
      if (!ALLOWED_JOURNAL_TABLES.has(ch.target_table)) continue;
      if (ch.operation === "INSERT") {
        const res = await tx.execute(`DELETE FROM ${ch.target_table} WHERE id = $1`, [ch.record_id]);
        revertedInserts += res.rowCount;
      } else if (ch.operation === "UPDATE" && ch.before_row_json) {
        const beforeRow = JSON.parse(ch.before_row_json);
        const cols = Object.keys(beforeRow).filter((k) => k !== "id" && /^[a-zA-Z0-9_]+$/.test(k));
        if (cols.length > 0) {
          const setSql = cols.map((c, idx) => `${c} = $${idx + 1}`).join(", ");
          const vals = cols.map((c) => beforeRow[c] === void 0 ? null : beforeRow[c]);
          const res = await tx.execute(`UPDATE ${ch.target_table} SET ${setSql} WHERE id = $${cols.length + 1}`, [
            ...vals,
            ch.record_id
          ]);
          revertedUpdates += res.rowCount;
        }
      }
      await tx.execute(`UPDATE excel_sync_changes SET rolled_back = 1 WHERE id = $1`, [ch.id]);
    }
    await tx.execute(
      `UPDATE excel_sync_jobs SET sync_status = 'ROLLED_BACK', rolled_back_by = $1, rolled_back_at = $2 WHERE id = $3`,
      [opts.actorId, now, opts.jobId]
    );
  });
  return { jobId: opts.jobId, revertedInserts, revertedUpdates };
}
function buildValidationErrorsCsv(errors) {
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["Worksheet", "RowNumber", "Severity", "Code", "Message"];
  const lines = [header.join(",")];
  for (const e of errors) {
    lines.push([esc(e.worksheet), esc(e.rowNumber), esc(e.severity), esc(e.code), esc(e.message)].join(","));
  }
  return lines.join("\n");
}
function buildFailedRecordsCsv(failedRecords) {
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rawKeys = Array.from(
    new Set(failedRecords.flatMap((r) => Object.keys(r.raw || {}).filter((k) => k !== "worksheet_name" && k !== "source_row_number")))
  );
  const header = ["Worksheet", "RowNumber", "ValidationErrors", ...rawKeys];
  const lines = [header.map(esc).join(",")];
  for (const rec of failedRecords) {
    lines.push(
      [
        esc(rec.worksheet),
        esc(rec.rowNumber),
        esc((rec.errors || []).join(" | ")),
        ...rawKeys.map((k) => esc(rec.raw?.[k] ?? ""))
      ].join(",")
    );
  }
  return lines.join("\n");
}

// server/routes/excelSync.ts
var maxUploadMb2 = Math.max(5, Math.min(50, Number(process.env.MAX_UPLOAD_SIZE_MB || 25)));
var syncUpload = multer4({
  storage: multer4.memoryStorage(),
  limits: { fileSize: maxUploadMb2 * 1024 * 1024 }
});
function createExcelSyncRouter(db) {
  const router = express8.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSuperAdmin);
  router.get("/datasets", (_req, res) => {
    res.json({ datasets: Object.values(DATASET_DEFINITIONS) });
  });
  router.get("/templates/:datasetType", async (req, res) => {
    const datasetType = String(req.params.datasetType || "").trim();
    if (!DATASET_DEFINITIONS[datasetType]) {
      res.status(400).json({ detail: "Unknown dataset template requested." });
      return;
    }
    const buf = await generateOfficialTemplateWorkbook(db, datasetType);
    const fname = `OHB_PCMS_Template_${datasetType}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    res.send(buf);
  });
  router.get("/jobs", async (_req, res) => {
    const jobs = await db.query(
      `SELECT j.*,
              c.name AS campaign_name,
              c.code AS campaign_code,
              c.round_label,
              u1.full_name AS uploaded_by_name,
              u1.username AS uploaded_by_username,
              u2.full_name AS confirmed_by_name,
              u3.full_name AS rolled_back_by_name
       FROM excel_sync_jobs j
       LEFT JOIN campaigns c ON c.id = j.campaign_id
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       LEFT JOIN users u3 ON u3.id = j.rolled_back_by
       ORDER BY j.created_at DESC, j.id DESC
       LIMIT 100`
    );
    res.json({
      jobs: jobs.map((j) => ({
        ...j,
        selected_worksheets: JSON.parse(String(j.selected_worksheets_json || "[]")),
        mapping: JSON.parse(String(j.mapping_json || "{}")),
        validation_summary: JSON.parse(String(j.validation_summary_json || "{}"))
      }))
    });
  });
  router.get("/jobs/:id", async (req, res) => {
    const id = Number(req.params.id);
    const job = await db.queryOne(
      `SELECT j.*,
              c.name AS campaign_name,
              c.round_label,
              u1.full_name AS uploaded_by_name,
              u2.full_name AS confirmed_by_name,
              u3.full_name AS rolled_back_by_name
       FROM excel_sync_jobs j
       LEFT JOIN campaigns c ON c.id = j.campaign_id
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       LEFT JOIN users u3 ON u3.id = j.rolled_back_by
       WHERE j.id = $1`,
      [id]
    );
    if (!job) {
      res.status(404).json({ detail: "Excel sync job not found." });
      return;
    }
    res.json({
      job: {
        ...job,
        selected_worksheets: JSON.parse(String(job.selected_worksheets_json || "[]")),
        mapping: JSON.parse(String(job.mapping_json || "{}")),
        validation_summary: JSON.parse(String(job.validation_summary_json || "{}")),
        validation_errors: JSON.parse(String(job.validation_errors_json || "[]")),
        failed_records: JSON.parse(String(job.failed_records_json || "[]"))
      }
    });
  });
  router.post("/upload", syncUpload.single("file"), async (req, res) => {
    const actor = req.authUser;
    const file = req.file;
    const campaignId = Number(req.body?.campaignId || 1);
    const requestedDatasetType = req.body?.datasetType ? String(req.body.datasetType) : void 0;
    if (!file) {
      res.status(400).json({ detail: "Please attach an Excel (.xlsx, .xls) or CSV (.csv) file." });
      return;
    }
    const ext = file.originalname.toLowerCase().split(".").pop() || "";
    if (!["xlsx", "xls", "csv"].includes(ext)) {
      res.status(400).json({ detail: "Unsupported file extension. Upload .xlsx, .xls, or .csv files only." });
      return;
    }
    const magicCheck = validateUploadMagicBytes(file.buffer, ext);
    if (!magicCheck.ok) {
      res.status(400).json({ detail: magicCheck.error || "Invalid file signature." });
      return;
    }
    try {
      const checksum = sha256Hex(file.buffer);
      const created = await createInitialSyncJob(db, {
        campaignId,
        datasetType: requestedDatasetType,
        fileName: file.originalname,
        fileExt: ext,
        fileBuffer: file.buffer,
        checksum,
        userId: actor.id
      });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "EXCEL_SYNC_FILE_UPLOADED",
        entityType: "excel_sync_jobs",
        entityId: created.jobId,
        afterState: {
          fileName: file.originalname,
          fileExt: ext,
          campaignId,
          detectedDatasetType: created.detectedDatasetType,
          totalRows: created.parsed.totalRows
        },
        req
      });
      res.status(201).json({
        jobId: created.jobId,
        syncStatus: "PENDING_VALIDATION",
        fileName: file.originalname,
        fileExt: ext,
        campaign: created.campaign,
        detectedDatasetType: created.detectedDatasetType,
        totalRows: created.parsed.totalRows,
        sheets: created.parsed.sheets.map((s) => ({
          worksheet: s.worksheet,
          isSummarySheet: s.isSummarySheet,
          detectedDayNumber: s.detectedDayNumber,
          headerRowNumber: s.headerRowNumber,
          dataStartRowNumber: s.dataStartRowNumber,
          dataRowCount: s.dataRowCount,
          isOhbPositionalLayout: s.isOhbPositionalLayout,
          columns: s.columns,
          sampleRows: s.rows.slice(0, 8).map((r) => ({ rowNumber: r.rowNumber, ...r.cells }))
        })),
        allColumns: created.parsed.allColumns,
        suggestedMapping: created.suggestedMapping,
        matchedHeaders: created.matchedHeaders,
        unrecognizedColumns: created.unrecognizedColumns,
        missingRequiredFields: created.missingRequiredFields
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to parse uploaded spreadsheet." });
    }
  });
  router.post("/jobs/:id/validate", async (req, res) => {
    const actor = req.authUser;
    const jobId = Number(req.params.id);
    const {
      campaignId,
      datasetType,
      selectedWorksheets,
      mapping,
      conflictMode,
      targetReportStatus
    } = req.body ?? {};
    try {
      const result = await validateSyncJob(db, {
        jobId,
        campaignId: campaignId ? Number(campaignId) : void 0,
        datasetType: datasetType ? String(datasetType) : void 0,
        selectedWorksheets: Array.isArray(selectedWorksheets) ? selectedWorksheets.map(String) : void 0,
        mapping: mapping && typeof mapping === "object" ? mapping : void 0,
        conflictMode,
        targetReportStatus
      });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "EXCEL_SYNC_VALIDATED",
        entityType: "excel_sync_jobs",
        entityId: jobId,
        afterState: {
          syncStatus: result.syncStatus,
          datasetType: result.datasetType,
          counts: result.counts
        },
        req
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Validation failed." });
    }
  });
  router.post("/jobs/:id/confirm", async (req, res) => {
    const actor = req.authUser;
    const jobId = Number(req.params.id);
    const { allowPartialWithErrors, conflictMode, targetReportStatus } = req.body ?? {};
    try {
      const outcome = await confirmExcelSyncJob(db, {
        jobId,
        actorId: actor.id,
        actorUsername: actor.username,
        allowPartialWithErrors: Boolean(allowPartialWithErrors),
        conflictMode,
        targetReportStatus
      });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "EXCEL_SYNC_CONFIRMED",
        entityType: "excel_sync_jobs",
        entityId: jobId,
        afterState: outcome,
        req
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "EXCEL_SYNC_FAILED",
        entityType: "excel_sync_jobs",
        entityId: jobId,
        afterState: { error: err instanceof Error ? err.message : "Sync failed" },
        req
      }).catch(() => void 0);
      res.status(409).json({ detail: err instanceof Error ? err.message : "Synchronization failed." });
    }
  });
  router.post("/jobs/:id/rollback", async (req, res) => {
    const actor = req.authUser;
    const jobId = Number(req.params.id);
    try {
      const outcome = await rollbackExcelSyncJob(db, { jobId, actorId: actor.id });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "EXCEL_SYNC_ROLLED_BACK",
        entityType: "excel_sync_jobs",
        entityId: jobId,
        afterState: outcome,
        req
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(409).json({ detail: err instanceof Error ? err.message : "Rollback failed." });
    }
  });
  router.get("/jobs/:id/download/:kind", async (req, res) => {
    const jobId = Number(req.params.id);
    const kind = String(req.params.kind || "").toLowerCase();
    const job = await db.queryOne(
      `SELECT j.*, u1.full_name AS uploaded_by_name, u2.full_name AS confirmed_by_name
       FROM excel_sync_jobs j
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       WHERE j.id = $1`,
      [jobId]
    );
    if (!job) {
      res.status(404).json({ detail: "Sync job not found." });
      return;
    }
    if (kind === "summary") {
      const payload = {
        jobId: job.id,
        fileName: job.file_name,
        datasetType: job.dataset_type,
        campaignYear: job.campaign_year,
        roundNumber: job.round_number,
        syncStatus: job.sync_status,
        conflictMode: job.conflict_mode,
        targetReportStatus: job.target_report_status,
        counts: {
          totalRows: job.total_rows,
          validRows: job.valid_rows,
          invalidRows: job.invalid_rows,
          duplicateRows: job.duplicate_rows,
          ambiguousRows: job.ambiguous_rows,
          insertedRows: job.inserted_rows,
          updatedRows: job.updated_rows,
          skippedRows: job.skipped_rows,
          failedRows: job.failed_rows
        },
        preImportBackupFile: job.pre_import_backup_file,
        uploadedBy: job.uploaded_by_name,
        confirmedBy: job.confirmed_by_name,
        createdAt: job.created_at,
        completedAt: job.completed_at,
        rolledBackAt: job.rolled_back_at,
        validationSummary: JSON.parse(String(job.validation_summary_json || "{}"))
      };
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Disposition", `attachment; filename="excel_sync_summary_${jobId}.json"`);
      res.send(JSON.stringify(payload, null, 2));
      return;
    }
    if (kind === "errors") {
      const errors = JSON.parse(String(job.validation_errors_json || "[]"));
      const csv = buildValidationErrorsCsv(errors);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="excel_sync_errors_${jobId}.csv"`);
      res.send(csv);
      return;
    }
    if (kind === "failed") {
      const failed = JSON.parse(String(job.failed_records_json || "[]"));
      const csv = buildFailedRecordsCsv(failed);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="excel_sync_failed_records_${jobId}.csv"`);
      res.send(csv);
      return;
    }
    if (kind === "original") {
      try {
        const fullPath = resolveSafeSyncFilePath(String(job.stored_file_path));
        if (!fs11.existsSync(fullPath)) {
          res.status(404).json({ detail: "Original uploaded file is no longer available on disk." });
          return;
        }
        const dlName = String(job.file_name).replace(/["\r\n]/g, "_");
        res.setHeader("Content-Disposition", `attachment; filename="${dlName}"`);
        res.sendFile(fullPath);
      } catch {
        res.status(400).json({ detail: "Invalid stored file path." });
      }
      return;
    }
    res.status(400).json({ detail: "Unsupported download kind. Use summary, errors, failed, or original." });
  });
  return router;
}

// server/routes/securityAreas.ts
import express9 from "express";
function createSecurityAreasRouter(db) {
  const router = express9.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("securityAreas"));
  router.get("/", requirePermission("security_area:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const search = req.query.search ? String(req.query.search).trim().toLowerCase() : null;
    const params = [campaignId];
    let idx = 2;
    let where = "saa.campaign_id = $1";
    if (zoneId) {
      where += ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    if (woredaId) {
      where += ` AND saa.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (status) {
      where += ` AND saa.accessibility_status = $${idx++}`;
      params.push(status);
    }
    if (search) {
      where += ` AND (LOWER(s.name) LIKE $${idx} OR LOWER(w.name) LIKE $${idx} OR LOWER(z.name) LIKE $${idx})`;
      params.push(`%${search}%`);
      idx++;
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const areas = await db.query(
      `SELECT saa.*, s.name AS settlement_name, s.code AS settlement_code,
              s.kebele_name, s.latitude, s.longitude, s.coords_verified,
              w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COALESCE(SUM(
                COALESCE(vr.age_0_11m_vaccinated_before, 0) + COALESCE(vr.age_0_11m_not_vaccinated_before, 0) +
                COALESCE(vr.age_12_59m_vaccinated_before, 0) + COALESCE(vr.age_12_59m_not_vaccinated_before, 0)
              ), 0) AS total_vaccinated_0_59m,
              COALESCE(SUM(
                COALESCE(vr.age_60_120m_vaccinated_before, 0) + COALESCE(vr.age_60_120m_not_vaccinated_before, 0)
              ), 0) AS total_vaccinated_60_120m
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = saa.campaign_id AND ct.settlement_id = saa.settlement_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = saa.campaign_id AND dr.settlement_id = saa.settlement_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE ${where} AND ${scope.sql}
       GROUP BY saa.id, s.id, w.id, z.id, r.id, ct.total_planned_target
       ORDER BY COALESCE(saa.source_sn, 99999), z.name, w.name, s.name`,
      [...params, ...scope.params]
    );
    const statusCounts = {
      ACCESSIBLE: 0,
      PARTIALLY_ACCESSIBLE: 0,
      INACCESSIBLE: 0,
      ACCESS_RESTORED: 0,
      UNDER_ASSESSMENT: 0
    };
    let totalUnreached = 0;
    let verifiedCoordCount = 0;
    for (const a of areas) {
      const st = String(a.accessibility_status);
      statusCounts[st] = (statusCounts[st] || 0) + 1;
      totalUnreached += Number(a.unreached_population || 0);
      if (a.coords_verified) verifiedCoordCount++;
    }
    res.json({
      areas: areas.map((a) => ({
        ...a,
        coords_verified: Boolean(a.coords_verified)
      })),
      summary: {
        totalSettlements: areas.length,
        statusCounts,
        totalUnreachedPopulation: totalUnreached,
        verifiedCoordinatesCount: verifiedCoordCount
      }
    });
  });
  router.put("/:id", requirePermission("security_area:manage"), async (req, res) => {
    const actor = req.authUser;
    const areaId = Number(req.params.id);
    const existing = await db.queryOne(
      `SELECT id, woreda_id FROM security_affected_areas WHERE id = $1`,
      [areaId]
    );
    if (!existing) {
      res.status(404).json({ detail: "Security-affected area record not found." });
      return;
    }
    if (!await canAccessWoreda(db, actor, existing.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const {
      securityClassification,
      accessibilityStatus,
      unreachedPopulation,
      operationalRemarks,
      responsibleOfficerName,
      subZoneNote
    } = req.body ?? {};
    const allowedStatuses = /* @__PURE__ */ new Set([
      "ACCESSIBLE",
      "PARTIALLY_ACCESSIBLE",
      "INACCESSIBLE",
      "ACCESS_RESTORED",
      "UNDER_ASSESSMENT"
    ]);
    if (accessibilityStatus && !allowedStatuses.has(String(accessibilityStatus))) {
      res.status(400).json({ detail: "Invalid accessibilityStatus value." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE security_affected_areas SET
        security_classification = COALESCE($1, security_classification),
        accessibility_status = COALESCE($2, accessibility_status),
        unreached_population = COALESCE($3, unreached_population),
        operational_remarks = COALESCE($4, operational_remarks),
        responsible_officer_id = $5,
        responsible_officer_name = COALESCE($6, responsible_officer_name),
        sub_zone_note = COALESCE($7, sub_zone_note),
        last_status_update = $8,
        updated_at = $9
       WHERE id = $10`,
      [
        securityClassification || null,
        accessibilityStatus || null,
        unreachedPopulation != null ? Math.max(0, Number(unreachedPopulation)) : null,
        operationalRemarks !== void 0 ? operationalRemarks : null,
        actor.id,
        responsibleOfficerName || actor.fullName,
        subZoneNote !== void 0 ? subZoneNote : null,
        now,
        now,
        areaId
      ]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SECURITY_AREA_UPDATED",
      entityType: "security_affected_areas",
      entityId: areaId,
      afterState: req.body,
      req
    });
    res.json({ ok: true });
  });
  router.post("/", requirePermission("security_area:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      campaignId,
      woredaId,
      settlementName,
      kebeleName,
      securityClassification,
      accessibilityStatus,
      unreachedPopulation,
      operationalRemarks,
      responsibleOfficerName,
      latitude,
      longitude
    } = req.body ?? {};
    if (!campaignId || !woredaId || !settlementName) {
      res.status(400).json({ detail: "campaignId, woredaId, and settlementName are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const id = await db.transaction(async (tx) => {
      let settlement = await tx.queryOne(
        `SELECT id FROM settlements WHERE woreda_id = $1 AND LOWER(name) = LOWER($2)`,
        [Number(woredaId), String(settlementName).trim()]
      );
      let settlementId = settlement?.id;
      if (!settlementId) {
        const lat = latitude != null && latitude !== "" ? Number(latitude) : null;
        const lng = longitude != null && longitude !== "" ? Number(longitude) : null;
        settlementId = await tx.insertReturningId(
          `INSERT INTO settlements (woreda_id, code, name, kebele_name, latitude, longitude, coords_verified, is_security_affected)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
          [
            Number(woredaId),
            `ST_CUSTOM_${Date.now()}`,
            String(settlementName).trim(),
            kebeleName ? String(kebeleName).trim() : null,
            lat,
            lng,
            lat != null && lng != null ? 1 : 0
          ]
        );
      } else {
        await tx.execute(`UPDATE settlements SET is_security_affected = 1 WHERE id = $1`, [settlementId]);
      }
      return await tx.insertReturningId(
        `INSERT INTO security_affected_areas (
          campaign_id, woreda_id, settlement_id, security_classification,
          accessibility_status, unreached_population, operational_remarks,
          responsible_officer_id, responsible_officer_name, last_status_update
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          Number(campaignId),
          Number(woredaId),
          settlementId,
          securityClassification || "CONFLICT_AFFECTED",
          accessibilityStatus || "UNDER_ASSESSMENT",
          Math.max(0, Number(unreachedPopulation || 0)),
          operationalRemarks || null,
          actor.id,
          responsibleOfficerName || actor.fullName,
          now
        ]
      );
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SECURITY_AREA_CREATED",
      entityType: "security_affected_areas",
      entityId: id,
      afterState: req.body,
      req
    });
    res.status(201).json({ id });
  });
  return router;
}

// server/routes/smtp.ts
import express10 from "express";
function requireSuperAdmin2(req, res, next) {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ detail: "Authentication required." });
    return;
  }
  if (user.roleCode !== "SUPER_ADMIN") {
    res.status(403).json({ detail: "Only Super Administrators can access SMTP and Email Configuration." });
    return;
  }
  next();
}
function createSmtpRouter(db) {
  const router = express10.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth, requireSuperAdmin2);
  router.get("/config", async (_req, res) => {
    const config = await getPublicSmtpConfig(db);
    res.json({ config });
  });
  router.put("/config", async (req, res) => {
    const actor = req.authUser;
    const body = req.body ?? {};
    try {
      const config = await saveSmtpConfig(db, body, actor.id);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: "SMTP_CONFIG_SAVED",
        entityType: "smtp_configurations",
        entityId: config.id ?? void 0,
        afterState: {
          smtpHost: config.smtpHost,
          smtpPort: config.smtpPort,
          encryption: config.encryption,
          smtpUsername: config.smtpUsername,
          senderName: config.senderName,
          senderEmail: config.senderEmail,
          replyToEmail: config.replyToEmail,
          connectionTimeoutSec: config.connectionTimeoutSec,
          validateCertificates: config.validateCertificates,
          isEnabled: config.isEnabled,
          passwordUpdated: Boolean(body.smtpPassword && body.smtpPassword.length > 0),
          passwordCleared: Boolean(body.clearPassword)
        },
        req
      });
      res.json({ config });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid SMTP configuration.";
      if (msg.startsWith("VALIDATION:")) {
        res.status(400).json({ detail: msg.slice("VALIDATION:".length) });
        return;
      }
      res.status(500).json({ detail: "Failed to save SMTP configuration." });
    }
  });
  router.patch("/config/status", async (req, res) => {
    const actor = req.authUser;
    const isEnabled = Boolean(req.body?.isEnabled);
    try {
      const config = await setSmtpEnabled(db, isEnabled, actor.id);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: isEnabled ? "SMTP_ENABLED" : "SMTP_DISABLED",
        entityType: "smtp_configurations",
        entityId: config.id ?? void 0,
        afterState: { isEnabled },
        req
      });
      res.json({ config });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to update SMTP status.";
      if (msg.startsWith("VALIDATION:")) {
        res.status(400).json({ detail: msg.slice("VALIDATION:".length) });
        return;
      }
      res.status(500).json({ detail: "Failed to update SMTP status." });
    }
  });
  router.post("/test-connection", async (req, res) => {
    const actor = req.authUser;
    const override = req.body && typeof req.body === "object" && req.body.smtpHost ? req.body : void 0;
    const result = await testSmtpConnection(db, override);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SMTP_CONNECTION_TESTED",
      entityType: "smtp_configurations",
      afterState: { ok: result.ok, status: result.status, message: result.message },
      req
    });
    res.status(result.ok ? 200 : 422).json(result);
  });
  router.post("/send-test-email", async (req, res) => {
    const actor = req.authUser;
    const recipientEmail = String(req.body?.recipientEmail || "").trim();
    if (!isValidEmail(recipientEmail)) {
      res.status(400).json({ detail: "A valid recipient email address is required." });
      return;
    }
    const override = req.body?.smtpHost ? req.body : void 0;
    const result = await sendTestEmail(db, {
      recipientEmail,
      actorUserId: actor.id,
      actorName: actor.fullName,
      overrideInput: override
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SMTP_TEST_EMAIL_SENT",
      entityType: "email_delivery_logs",
      entityId: result.logId ?? void 0,
      afterState: { recipientEmail, ok: result.ok, status: result.status },
      req
    });
    res.status(result.ok ? 200 : 422).json(result);
  });
  router.get("/notifications", async (_req, res) => {
    const rows = await db.query(
      `SELECT * FROM email_notification_settings`
    );
    const orderMap = new Map(EMAIL_NOTIFICATION_EVENTS.map((e, i) => [e.eventKey, i]));
    const sorted = rows.map((r) => ({
      eventKey: String(r.event_key),
      eventName: String(r.event_name),
      description: String(r.description || ""),
      isEnabled: Boolean(r.is_enabled),
      recipientScope: String(r.recipient_scope),
      updatedAt: r.updated_at ? String(r.updated_at) : null
    })).sort((a, b) => (orderMap.get(a.eventKey) ?? 99) - (orderMap.get(b.eventKey) ?? 99));
    res.json({ settings: sorted });
  });
  router.patch("/notifications/:eventKey", async (req, res) => {
    const actor = req.authUser;
    const eventKey = String(req.params.eventKey);
    const existing = await db.queryOne(
      `SELECT * FROM email_notification_settings WHERE event_key = $1`,
      [eventKey]
    );
    if (!existing) {
      res.status(404).json({ detail: "Notification event not found." });
      return;
    }
    const { isEnabled, recipientScope } = req.body ?? {};
    const nextScope = recipientScope && ["TARGET_USER", "ADMINS", "COORDINATORS", "ALL_ACTIVE_USERS"].includes(String(recipientScope)) ? String(recipientScope) : String(existing.recipient_scope);
    const nextEnabled = isEnabled !== void 0 ? isEnabled ? 1 : 0 : Number(existing.is_enabled);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE email_notification_settings SET is_enabled = $1, recipient_scope = $2, updated_by = $3, updated_at = $4 WHERE event_key = $5`,
      [nextEnabled, nextScope, actor.id, now, eventKey]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "EMAIL_NOTIFICATION_SETTING_UPDATED",
      entityType: "email_notification_settings",
      afterState: { eventKey, isEnabled: Boolean(nextEnabled), recipientScope: nextScope },
      req
    });
    res.json({ ok: true, eventKey, isEnabled: Boolean(nextEnabled), recipientScope: nextScope });
  });
  router.get("/templates", async (_req, res) => {
    const rows = await db.query(
      `SELECT t.event_key, t.subject_template, t.body_template, t.sender_name, t.updated_at,
              s.event_name, s.description, s.is_enabled
       FROM email_templates t
       LEFT JOIN email_notification_settings s ON s.event_key = t.event_key`
    );
    const orderMap = new Map(EMAIL_NOTIFICATION_EVENTS.map((e, i) => [e.eventKey, i]));
    const templates = rows.map((r) => ({
      eventKey: String(r.event_key),
      eventName: String(r.event_name || r.event_key),
      description: String(r.description || ""),
      isEnabled: r.is_enabled != null ? Boolean(r.is_enabled) : true,
      subjectTemplate: String(r.subject_template),
      bodyTemplate: String(r.body_template),
      senderName: String(r.sender_name || DEFAULT_SENDER_NAME),
      updatedAt: r.updated_at ? String(r.updated_at) : null
    })).sort((a, b) => (orderMap.get(a.eventKey) ?? 99) - (orderMap.get(b.eventKey) ?? 99));
    res.json({
      templates,
      availablePlaceholders: [
        "{{user_name}}",
        "{{campaign_year}}",
        "{{campaign_round}}",
        "{{submission_date}}",
        "{{system_name}}",
        "{{reset_link}}"
      ]
    });
  });
  router.put("/templates/:eventKey", async (req, res) => {
    const actor = req.authUser;
    const eventKey = String(req.params.eventKey);
    const existing = await db.queryOne(`SELECT event_key FROM email_templates WHERE event_key = $1`, [eventKey]);
    if (!existing) {
      res.status(404).json({ detail: "Email template not found." });
      return;
    }
    const { subjectTemplate, bodyTemplate, senderName } = req.body ?? {};
    if (!subjectTemplate || !String(subjectTemplate).trim() || !bodyTemplate || !String(bodyTemplate).trim()) {
      res.status(400).json({ detail: "Email subject and body templates are required." });
      return;
    }
    const cleanSender = senderName ? String(senderName).replace(/[\r\n]+/g, " ").trim() : DEFAULT_SENDER_NAME;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `UPDATE email_templates SET subject_template = $1, body_template = $2, sender_name = $3, updated_by = $4, updated_at = $5 WHERE event_key = $6`,
      [String(subjectTemplate).trim(), String(bodyTemplate).trim(), cleanSender, actor.id, now, eventKey]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "EMAIL_TEMPLATE_UPDATED",
      entityType: "email_templates",
      afterState: { eventKey, senderName: cleanSender },
      req
    });
    res.json({ ok: true });
  });
  router.post("/templates/:eventKey/preview", async (req, res) => {
    const { subjectTemplate, bodyTemplate, senderName } = req.body ?? {};
    const sampleVars = {
      user_name: "Dr. Tolosa Regassa",
      username: "tolosa.regassa",
      campaign_year: "2026",
      campaign_round: "Round 1",
      submission_date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 16).replace("T", " ") + " UTC",
      system_name: "OHB-PCMS",
      reset_link: "https://pcms.ohb.gov.et/reset?token=SAMPLE_TOKEN_PREVIEW",
      file_name: "Oromia_Day1_SIA_Workbook.xlsx",
      imported_count: "258",
      error_summary: "2 woredas pending approval before daily cut-off.",
      alert_title: "Cold-Chain Wastage Threshold Exceeded",
      alert_severity: "CRITICAL",
      maintenance_window: "Saturday 22:00 \u2013 23:30 EAT (database index optimization)"
    };
    const subject = interpolateTemplate(String(subjectTemplate || ""), sampleVars);
    const bodyText = interpolateTemplate(String(bodyTemplate || ""), sampleVars);
    const rendered = renderOhbEmailHtml({
      senderName: String(senderName || DEFAULT_SENDER_NAME),
      subject,
      bodyText,
      campaignYear: sampleVars.campaign_year,
      campaignRound: sampleVars.campaign_round
    });
    res.json({ subject, ...rendered });
  });
  router.get("/logs", async (req, res) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.max(5, Math.min(100, Number(req.query.pageSize || 20)));
    const search = req.query.search ? String(req.query.search).trim() : "";
    const status = req.query.status ? String(req.query.status).trim() : "";
    const notificationType = req.query.notificationType ? String(req.query.notificationType).trim() : "";
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom).trim() : "";
    const dateTo = req.query.dateTo ? String(req.query.dateTo).trim() : "";
    const clauses = ["1=1"];
    const params = [];
    let idx = 1;
    if (search) {
      clauses.push(`(LOWER(recipient_email) LIKE LOWER($${idx}) OR LOWER(subject) LIKE LOWER($${idx}) OR LOWER(COALESCE(error_message,'')) LIKE LOWER($${idx}))`);
      params.push(`%${search}%`);
      idx++;
    }
    if (status && ["QUEUED", "SENT", "DELIVERY_CONFIRMED", "FAILED"].includes(status)) {
      clauses.push(`delivery_status = $${idx++}`);
      params.push(status);
    }
    if (notificationType) {
      clauses.push(`notification_type = $${idx++}`);
      params.push(notificationType);
    }
    if (dateFrom) {
      clauses.push(`substr(CAST(created_at AS TEXT), 1, 10) >= $${idx++}`);
      params.push(dateFrom);
    }
    if (dateTo) {
      clauses.push(`substr(CAST(created_at AS TEXT), 1, 10) <= $${idx++}`);
      params.push(dateTo);
    }
    const where = clauses.join(" AND ");
    const countRow = await db.queryOne(
      `SELECT COUNT(*) AS total FROM email_delivery_logs WHERE ${where}`,
      params
    );
    const total = Number(countRow?.total || 0);
    const offset = (page - 1) * pageSize;
    const logs = await db.query(
      `SELECT id, recipient_email, recipient_name, subject, notification_type,
              delivery_status, attempt_count, provider_message_id, smtp_response,
              error_message, created_at, sent_at, confirmed_at
       FROM email_delivery_logs
       WHERE ${where}
       ORDER BY id DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, pageSize, offset]
    );
    const statusCounts = await db.query(
      `SELECT delivery_status, COUNT(*) AS cnt FROM email_delivery_logs GROUP BY delivery_status`
    );
    const stats = {
      queued: Number(statusCounts.find((s) => s.delivery_status === "QUEUED")?.cnt || 0),
      sent: Number(statusCounts.find((s) => s.delivery_status === "SENT")?.cnt || 0),
      confirmed: Number(statusCounts.find((s) => s.delivery_status === "DELIVERY_CONFIRMED")?.cnt || 0),
      failed: Number(statusCounts.find((s) => s.delivery_status === "FAILED")?.cnt || 0)
    };
    res.json({ logs, total, page, pageSize, stats });
  });
  router.post("/dispatch-event", async (req, res) => {
    const actor = req.authUser;
    const { eventKey, messageSummary, campaignId } = req.body ?? {};
    if (!["REPORTING_DEADLINE_REMINDER", "SYSTEM_MAINTENANCE"].includes(String(eventKey))) {
      res.status(400).json({ detail: "Only REPORTING_DEADLINE_REMINDER or SYSTEM_MAINTENANCE can be dispatched manually." });
      return;
    }
    let campaignYear = "";
    let campaignRound = "";
    let pendingSummary = String(messageSummary || "").trim();
    if (eventKey === "REPORTING_DEADLINE_REMINDER") {
      const camp = campaignId ? await db.queryOne(
        `SELECT id, campaign_year, round_label, round_number FROM campaigns WHERE id = $1`,
        [Number(campaignId)]
      ) : await db.queryOne(
        `SELECT id, campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
      );
      if (camp) {
        campaignYear = String(camp.campaign_year);
        campaignRound = camp.round_label || `Round ${camp.round_number}`;
        if (!pendingSummary) {
          const stats = await db.queryOne(
            `SELECT COUNT(*) AS total_reports, SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports
             FROM daily_reports WHERE campaign_id = $1 AND settlement_id IS NULL`,
            [camp.id]
          );
          pendingSummary = `${Number(stats?.draft_reports || 0)} draft report(s) pending submission out of ${Number(stats?.total_reports || 0)} logged woreda reports.`;
        }
      }
    }
    if (eventKey === "SYSTEM_MAINTENANCE" && !pendingSummary) {
      res.status(400).json({ detail: "Please provide the maintenance schedule/message before dispatching." });
      return;
    }
    const result = await sendEmailNotification(db, {
      eventKey,
      variables: {
        campaign_year: campaignYear || void 0,
        campaign_round: campaignRound || void 0,
        error_summary: pendingSummary,
        maintenance_window: pendingSummary
      },
      triggeredByUserId: actor.id
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: `EMAIL_EVENT_DISPATCHED_${eventKey}`,
      entityType: "email_delivery_logs",
      afterState: result,
      req
    });
    res.json(result);
  });
  return router;
}

// server/routes/surveillance.ts
import express11 from "express";
function createSurveillanceRouter(db) {
  const router = express11.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("surveillance"));
  router.get("/", requirePermission("surveillance:read"), async (req, res) => {
    const user = req.authUser;
    const canReadSensitive = user.permissions.includes("surveillance:sensitive_read");
    const campaignId = Number(req.query.campaignId || 1);
    const alertType = req.query.alertType ? String(req.query.alertType) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const params = [campaignId];
    let idx = 2;
    let where = "sa.campaign_id = $1";
    if (alertType) {
      where += ` AND sa.alert_type = $${idx++}`;
      params.push(alertType);
    }
    if (status) {
      where += ` AND sa.status = $${idx++}`;
      params.push(status);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const rows = await db.query(
      `SELECT sa.*, w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name,
              cd.day_label
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = sa.settlement_id
       LEFT JOIN campaign_days cd ON cd.id = sa.campaign_day_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY sa.reporting_date DESC, sa.id DESC`,
      [...params, ...scope.params]
    );
    const alerts = rows.map((r) => ({
      ...r,
      sensitive_case_details: canReadSensitive ? JSON.parse(String(r.sensitive_case_details_json || "{}")) : null,
      sensitive_case_restricted: !canReadSensitive,
      sensitive_case_details_json: void 0
    }));
    res.json({ alerts, canReadSensitive });
  });
  router.post("/", requirePermission("surveillance:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      settlementId,
      alertType,
      alertCount,
      reportingDate,
      status,
      followUpNotes,
      responsibleOfficerName,
      sensitiveCaseDetails,
      remarks
    } = req.body ?? {};
    if (!campaignId || !woredaId || !alertType || !reportingDate) {
      res.status(400).json({ detail: "campaignId, woredaId, alertType, and reportingDate are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const id = await db.insertReturningId(
      `INSERT INTO surveillance_alerts (
        campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type, alert_count,
        reporting_date, status, follow_up_notes, responsible_officer_id, responsible_officer_name,
        sensitive_case_details_json, remarks, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        settlementId ? Number(settlementId) : null,
        String(alertType),
        Math.max(1, Number(alertCount || 1)),
        String(reportingDate),
        status || "OPEN",
        followUpNotes || null,
        actor.id,
        responsibleOfficerName || actor.fullName,
        JSON.stringify(sensitiveCaseDetails || {}),
        remarks || null,
        actor.id
      ]
    );
    await notifyScopedReviewers(
      db,
      Number(woredaId),
      ["SURVEILLANCE_OFFICER", "ZONE_COORDINATOR", "REGIONAL_COORDINATOR"],
      `New ${alertType} Alert Logged`,
      `${alertCount || 1} ${alertType} alert(s) logged on ${reportingDate}.`,
      "SURVEILLANCE",
      "surveillance_alerts",
      id,
      actor.id
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SURVEILLANCE_ALERT_CREATED",
      entityType: "surveillance_alerts",
      entityId: id,
      afterState: { alertType, alertCount, woredaId, status: status || "OPEN" },
      req
    });
    res.status(201).json({ id });
  });
  router.put("/:id", requirePermission("surveillance:manage"), async (req, res) => {
    const actor = req.authUser;
    const alertId = Number(req.params.id);
    const existing = await db.queryOne(
      `SELECT id, woreda_id, sensitive_case_details_json FROM surveillance_alerts WHERE id = $1`,
      [alertId]
    );
    if (!existing) {
      res.status(404).json({ detail: "Surveillance alert not found." });
      return;
    }
    if (!await canAccessWoreda(db, actor, existing.woreda_id)) {
      res.status(403).json({ detail: "Geographical access denied." });
      return;
    }
    const { status, followUpNotes, responsibleOfficerName, remarks, sensitiveCaseDetails, alertCount } = req.body ?? {};
    const canWriteSensitive = actor.permissions.includes("surveillance:sensitive_read");
    const nextSensitiveJson = canWriteSensitive && sensitiveCaseDetails !== void 0 ? JSON.stringify(sensitiveCaseDetails) : existing.sensitive_case_details_json;
    await db.execute(
      `UPDATE surveillance_alerts SET
        alert_count = COALESCE($1, alert_count),
        status = COALESCE($2, status),
        follow_up_notes = COALESCE($3, follow_up_notes),
        responsible_officer_name = COALESCE($4, responsible_officer_name),
        remarks = COALESCE($5, remarks),
        sensitive_case_details_json = $6,
        updated_at = $7
       WHERE id = $8`,
      [
        alertCount != null ? Math.max(0, Number(alertCount)) : null,
        status || null,
        followUpNotes !== void 0 ? followUpNotes : null,
        responsibleOfficerName !== void 0 ? responsibleOfficerName : null,
        remarks !== void 0 ? remarks : null,
        nextSensitiveJson,
        (/* @__PURE__ */ new Date()).toISOString(),
        alertId
      ]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "SURVEILLANCE_ALERT_UPDATED",
      entityType: "surveillance_alerts",
      entityId: alertId,
      afterState: { status, alertCount },
      req
    });
    res.json({ ok: true });
  });
  return router;
}

// server/routes/users.ts
import crypto7 from "node:crypto";
import express12 from "express";
var VALID_SCOPES = /* @__PURE__ */ new Set(["NATIONAL", "REGION", "ZONE", "WOREDA", "SETTLEMENT"]);
async function normalizeAndValidateAssignments(db, actor, roleCode, rawAssignments) {
  const list = Array.isArray(rawAssignments) ? rawAssignments : [];
  if (roleCode !== "SUPER_ADMIN" && list.length === 0) {
    return { ok: false, status: 400, detail: "At least one geographical assignment is required for this role." };
  }
  const normalized = [];
  const actorIsNationalOrSuper = isNationalOrSuper(actor);
  for (const raw of list) {
    const scope = String(raw?.scopeLevel || "").toUpperCase();
    if (!VALID_SCOPES.has(scope)) {
      return { ok: false, status: 400, detail: `Invalid geographical scope_level: ${scope}` };
    }
    const scopeLevel = scope;
    if (scopeLevel === "NATIONAL") {
      if (!actorIsNationalOrSuper) {
        return { ok: false, status: 403, detail: "You cannot assign NATIONAL scope outside your regional/zone jurisdiction." };
      }
      normalized.push({ scopeLevel: "NATIONAL", regionId: null, zoneId: null, woredaId: null, settlementId: null });
      continue;
    }
    if (scopeLevel === "REGION") {
      const regionId = Number(raw.regionId);
      if (!regionId) return { ok: false, status: 400, detail: "regionId is required for REGION scope." };
      const reg = await db.queryOne(`SELECT id FROM regions WHERE id = $1`, [regionId]);
      if (!reg) return { ok: false, status: 400, detail: `Region id=${regionId} not found.` };
      if (!actorIsNationalOrSuper && !actor.assignments.some((a) => a.scope_level === "REGION" && a.region_id === regionId)) {
        return { ok: false, status: 403, detail: "Access denied: cannot assign a Region outside your assigned scope." };
      }
      normalized.push({ scopeLevel: "REGION", regionId, zoneId: null, woredaId: null, settlementId: null });
      continue;
    }
    if (scopeLevel === "ZONE") {
      const zoneId = Number(raw.zoneId);
      if (!zoneId) return { ok: false, status: 400, detail: "zoneId is required for ZONE scope." };
      const zRow = await db.queryOne(`SELECT id, region_id FROM zones WHERE id = $1`, [zoneId]);
      if (!zRow) return { ok: false, status: 400, detail: `Zone id=${zoneId} not found.` };
      if (!actorIsNationalOrSuper) {
        const hasZoneAccess = actor.assignments.some(
          (a) => a.scope_level === "REGION" && a.region_id === zRow.region_id || a.scope_level === "ZONE" && a.zone_id === zRow.id
        );
        if (!hasZoneAccess) {
          return { ok: false, status: 403, detail: "Access denied: cannot assign a Zone outside your jurisdiction." };
        }
      }
      normalized.push({ scopeLevel: "ZONE", regionId: zRow.region_id, zoneId: zRow.id, woredaId: null, settlementId: null });
      continue;
    }
    if (scopeLevel === "WOREDA") {
      const woredaId = Number(raw.woredaId);
      if (!woredaId) return { ok: false, status: 400, detail: "woredaId is required for WOREDA scope." };
      const wRow = await db.queryOne(
        `SELECT w.id, w.zone_id, z.region_id FROM woredas w JOIN zones z ON z.id = w.zone_id WHERE w.id = $1`,
        [woredaId]
      );
      if (!wRow) return { ok: false, status: 400, detail: `Woreda id=${woredaId} not found.` };
      if (!await canAccessWoreda(db, actor, wRow.id)) {
        return { ok: false, status: 403, detail: "Access denied: cannot assign a Woreda outside your jurisdiction." };
      }
      normalized.push({ scopeLevel: "WOREDA", regionId: wRow.region_id, zoneId: wRow.zone_id, woredaId: wRow.id, settlementId: null });
      continue;
    }
    const settlementId = Number(raw.settlementId);
    if (!settlementId) return { ok: false, status: 400, detail: "settlementId is required for SETTLEMENT scope." };
    const sRow = await db.queryOne(
      `SELECT s.id, s.woreda_id, w.zone_id, z.region_id
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE s.id = $1`,
      [settlementId]
    );
    if (!sRow) return { ok: false, status: 400, detail: `Settlement id=${settlementId} not found.` };
    if (!await canAccessSettlement(db, actor, sRow.id)) {
      return { ok: false, status: 403, detail: "Access denied: cannot assign a Settlement outside your jurisdiction." };
    }
    normalized.push({
      scopeLevel: "SETTLEMENT",
      regionId: sRow.region_id,
      zoneId: sRow.zone_id,
      woredaId: sRow.woreda_id,
      settlementId: sRow.id
    });
  }
  return { ok: true, assignments: normalized };
}
function validateActorRoleGovernance(actor, requestedRoleCode) {
  if (requestedRoleCode === "SUPER_ADMIN" && actor.roleCode !== "SUPER_ADMIN") {
    return "Only a Super Administrator can create or assign the SUPER_ADMIN role.";
  }
  if (actor.roleCode === "REGIONAL_COORDINATOR" && ["SUPER_ADMIN", "REGIONAL_ADMIN"].includes(requestedRoleCode)) {
    return "Regional Coordinators cannot assign SUPER_ADMIN or REGIONAL_ADMIN roles.";
  }
  if (actor.roleCode === "WOREDA_ADMIN" && ["SUPER_ADMIN", "REGIONAL_ADMIN", "REGIONAL_COORDINATOR", "ZONE_COORDINATOR"].includes(requestedRoleCode)) {
    return "Woreda Administrators cannot assign higher administrative or coordinator roles.";
  }
  return null;
}
async function getTargetUserSnapshot(db, targetId) {
  const user = await db.queryOne(
    `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.password_hash, u.role_id,
            r.code AS role_code, r.name AS role_name, u.is_active, u.invitation_status, u.activated_at
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [targetId]
  );
  if (!user) return null;
  const assignments = await db.query(
    `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
            rg.name AS region_name, zn.name AS zone_name, wr.name AS woreda_name, st.name AS settlement_name
     FROM user_geographical_assignments uga
     LEFT JOIN regions rg ON rg.id = uga.region_id
     LEFT JOIN zones zn ON zn.id = uga.zone_id
     LEFT JOIN woredas wr ON wr.id = uga.woreda_id
     LEFT JOIN settlements st ON st.id = uga.settlement_id
     WHERE uga.user_id = $1`,
    [targetId]
  );
  return { ...user, assignments };
}
function resolveBaseAppUrl(req) {
  return (process.env.APP_URL || `${req.protocol}://${req.get("host") || "localhost:3000"}`).replace(/\/$/, "");
}
function formatAssignmentsSummary(assignments) {
  if (!assignments || assignments.length === 0) return "Oromia Regional Scope";
  return assignments.map((a) => {
    const level = a.scope_level || a.scopeLevel || "WOREDA";
    if (level === "NATIONAL") return "National / Regional (All Oromia)";
    if (level === "SETTLEMENT") return `Settlement: ${a.settlement_name || ""} (${a.woreda_name || ""}, ${a.zone_name || ""})`;
    if (level === "WOREDA") return `Woreda: ${a.woreda_name || ""} (${a.zone_name || ""})`;
    if (level === "ZONE") return `Zone: ${a.zone_name || ""}`;
    return `Region: ${a.region_name || "Oromia"}`;
  }).join("; ");
}
function computeEffectiveInvitationStatus(userRow, latestInv) {
  if (Boolean(userRow.is_active) && (!userRow.invitation_status || userRow.invitation_status === "ACTIVATED")) {
    return "ACTIVATED";
  }
  const rawStatus = latestInv?.status || userRow.invitation_status || "PENDING";
  if ((rawStatus === "PENDING" || rawStatus === "SENT") && latestInv?.expires_at) {
    if (new Date(latestInv.expires_at).getTime() <= Date.now()) {
      return "EXPIRED";
    }
  }
  return rawStatus;
}
async function actorCanManageTargetUser(db, actor, target) {
  if (actor.roleCode === "SUPER_ADMIN") return { ok: true };
  if (target.role_code === "SUPER_ADMIN") {
    return {
      ok: false,
      status: 403,
      detail: "Protected account: Regional Administrators and Coordinators cannot modify, deactivate, or reset Super Administrator accounts."
    };
  }
  if (actor.roleCode === "REGIONAL_COORDINATOR" && target.role_code === "REGIONAL_ADMIN") {
    return {
      ok: false,
      status: 403,
      detail: "Regional Coordinators cannot modify Regional Administrator accounts."
    };
  }
  if (isNationalOrSuper(actor)) return { ok: true };
  if (target.assignments.some((a) => a.scope_level === "NATIONAL")) {
    return { ok: false, status: 403, detail: "Cannot manage a user with National/Global assignment." };
  }
  for (const ta of target.assignments) {
    if (ta.scope_level === "REGION" && ta.region_id) {
      if (actor.assignments.some((aa) => aa.scope_level === "REGION" && aa.region_id === ta.region_id)) {
        return { ok: true };
      }
    } else if (ta.scope_level === "ZONE" && ta.zone_id) {
      if (actor.assignments.some(
        (aa) => aa.scope_level === "REGION" && aa.region_id === ta.region_id || aa.scope_level === "ZONE" && aa.zone_id === ta.zone_id
      )) {
        return { ok: true };
      }
    } else if (ta.scope_level === "WOREDA" && ta.woreda_id) {
      if (await canAccessWoreda(db, actor, ta.woreda_id)) return { ok: true };
    } else if (ta.scope_level === "SETTLEMENT" && ta.settlement_id) {
      if (await canAccessSettlement(db, actor, ta.settlement_id)) return { ok: true };
    }
  }
  return { ok: false, status: 403, detail: "Access denied: target user is outside your assigned geographical jurisdiction." };
}
function createUsersRouter(db) {
  const router = express12.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("users"));
  router.get("/roles", requirePermission("user:read"), async (_req, res) => {
    const roles = await db.query(
      `SELECT r.id, r.code, r.name, r.description, r.is_read_only,
              COUNT(rp.permission_id) AS permission_count
       FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       GROUP BY r.id, r.code, r.name, r.description, r.is_read_only
       ORDER BY r.id`
    );
    res.json({ roles });
  });
  router.get("/", requirePermission("user:read"), async (req, res) => {
    const user = req.authUser;
    const users = await db.query(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id,
              r.code AS role_code, r.name AS role_name, u.is_active,
              u.invitation_status, u.activated_at, u.last_login_at, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       ORDER BY u.id DESC`
    );
    const assignments = await db.query(
      `SELECT uga.id, uga.user_id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
              rg.name AS region_name, zn.name AS zone_name, wr.name AS woreda_name, st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id`
    );
    const latestInvitations = await db.query(
      `SELECT id, user_id, status, expires_at, sent_at, activated_at, revoked_at, attempt_count, last_error, created_at
       FROM user_invitations
       ORDER BY id DESC`
    );
    const assignMap = /* @__PURE__ */ new Map();
    for (const a of assignments) {
      const list = assignMap.get(a.user_id) ?? [];
      list.push(a);
      assignMap.set(a.user_id, list);
    }
    const latestInvMap = /* @__PURE__ */ new Map();
    for (const inv of latestInvitations) {
      if (!latestInvMap.has(inv.user_id)) {
        latestInvMap.set(inv.user_id, inv);
      }
    }
    let enriched = users.map((u) => {
      const inv = latestInvMap.get(u.id) || null;
      const effectiveInvitationStatus = computeEffectiveInvitationStatus(u, inv);
      return {
        ...u,
        is_active: Boolean(u.is_active),
        invitation_status: effectiveInvitationStatus,
        invitation: inv ? {
          id: inv.id,
          status: effectiveInvitationStatus,
          expires_at: inv.expires_at,
          sent_at: inv.sent_at,
          activated_at: inv.activated_at,
          revoked_at: inv.revoked_at,
          attempt_count: inv.attempt_count,
          last_error: inv.last_error,
          created_at: inv.created_at
        } : null,
        assignments: assignMap.get(u.id) ?? []
      };
    });
    if (!isNationalOrSuper(user)) {
      const myZones = new Set(user.assignments.map((a) => a.zone_id).filter(Boolean));
      const myWoredas = new Set(user.assignments.map((a) => a.woreda_id).filter(Boolean));
      const myRegions = new Set(user.assignments.map((a) => a.region_id).filter(Boolean));
      enriched = enriched.filter((u) => {
        if (u.role_code === "SUPER_ADMIN") return false;
        return u.assignments.some(
          (a) => a.region_id && myRegions.has(a.region_id) || a.zone_id && myZones.has(a.zone_id) || a.woreda_id && myWoredas.has(a.woreda_id)
        );
      });
    }
    res.json({ users: enriched });
  });
  router.post("/", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const { username, email, fullName, phoneNumber, roleCode, assignments, expirationHours } = req.body ?? {};
    const cleanUsername = String(username || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanFullName = String(fullName || "").trim();
    const cleanRoleCode = String(roleCode || "").trim();
    if (!cleanUsername || !cleanEmail || !cleanFullName || !cleanRoleCode) {
      res.status(400).json({ detail: "Full name, username, official email address, and role are required." });
      return;
    }
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(cleanUsername)) {
      res.status(400).json({ detail: "Username must be 3-40 characters using letters, numbers, dots, underscores, or hyphens." });
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      res.status(400).json({ detail: "Enter a valid official email address." });
      return;
    }
    const govError = validateActorRoleGovernance(actor, cleanRoleCode);
    if (govError) {
      res.status(403).json({ detail: govError });
      return;
    }
    const role = await db.queryOne(`SELECT id, name FROM roles WHERE code = $1`, [cleanRoleCode]);
    if (!role) {
      res.status(400).json({ detail: `Unknown role code: ${cleanRoleCode}` });
      return;
    }
    const existing = await db.queryOne(
      `SELECT id, username, email, invitation_status FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)`,
      [cleanUsername, cleanEmail]
    );
    if (existing) {
      const sameEmail = existing.email.toLowerCase() === cleanEmail;
      res.status(409).json({
        detail: sameEmail ? `An account or pending invitation already exists for email "${cleanEmail}". Use Resend Invitation if the user has not activated yet.` : `Username "${cleanUsername}" is already taken.`
      });
      return;
    }
    const geoCheck = await normalizeAndValidateAssignments(db, actor, cleanRoleCode, assignments);
    if (!geoCheck.ok) {
      res.status(geoCheck.status).json({ detail: geoCheck.detail });
      return;
    }
    const expHours = Math.max(1, Math.min(720, Number(expirationHours || process.env.INVITATION_EXPIRY_HOURS || 72)));
    const expiresAt = new Date(Date.now() + expHours * 3600 * 1e3).toISOString();
    const rawToken = crypto7.randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(rawToken);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const pendingPlaceholderHash = `INVITE_PENDING:${crypto7.randomBytes(32).toString("hex")}`;
    const created = await db.transaction(async (tx) => {
      const uid = await tx.insertReturningId(
        `INSERT INTO users (username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password, invitation_status)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 'PENDING')`,
        [
          cleanUsername,
          cleanEmail,
          cleanFullName,
          phoneNumber ? String(phoneNumber).trim() : null,
          pendingPlaceholderHash,
          role.id
        ]
      );
      for (const a of geoCheck.assignments) {
        await tx.execute(
          `INSERT INTO user_geographical_assignments (user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, assigned_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [uid, a.scopeLevel, a.regionId, a.zoneId, a.woredaId, a.settlementId, actor.id]
        );
      }
      const invId = await tx.insertReturningId(
        `INSERT INTO user_invitations (
          user_id, email, username, role_code, token_hash, status, expires_at, attempt_count, invited_by, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, 1, $7, $8, $8)`,
        [uid, cleanEmail, cleanUsername, cleanRoleCode, tokenHash, expiresAt, actor.id, now]
      );
      return { uid, invId };
    });
    const snapshot = await getTargetUserSnapshot(db, created.uid);
    const geoSummary = formatAssignmentsSummary(snapshot?.assignments || []);
    const baseAppUrl = resolveBaseAppUrl(req);
    const activationLink = `${baseAppUrl}/activate-account?token=${encodeURIComponent(rawToken)}`;
    const emailRes = await sendUserInvitationEmail(db, {
      recipientEmail: cleanEmail,
      recipientName: cleanFullName,
      username: cleanUsername,
      roleName: role.name,
      geoScope: geoSummary,
      activationLink,
      expiresAt,
      expirationHours: expHours,
      baseAppUrl,
      triggeredByUserId: actor.id,
      secretsToRedact: [rawToken]
    });
    const doneAt = (/* @__PURE__ */ new Date()).toISOString();
    const finalStatus = emailRes.ok ? "SENT" : "FAILED";
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = $1, sent_at = $2, last_error = $3, updated_at = $4
         WHERE id = $5`,
        [finalStatus, emailRes.ok ? doneAt : null, emailRes.errorMessage || null, doneAt, created.invId]
      );
      await tx.execute(
        `UPDATE users SET invitation_status = $1, updated_at = $2 WHERE id = $3`,
        [finalStatus, doneAt, created.uid]
      );
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: emailRes.ok ? "USER_INVITATION_CREATED_AND_SENT" : "USER_INVITATION_CREATED_EMAIL_FAILED",
      entityType: "user_invitations",
      entityId: created.invId,
      afterState: {
        userId: created.uid,
        username: cleanUsername,
        email: cleanEmail,
        roleCode: cleanRoleCode,
        expiresAt,
        invitationStatus: finalStatus,
        emailError: emailRes.errorMessage || null,
        assignments: geoCheck.assignments
      },
      req
    });
    res.status(201).json({
      id: created.uid,
      invitationId: created.invId,
      invitationStatus: finalStatus,
      emailSent: emailRes.ok,
      emailError: emailRes.errorMessage,
      expiresAt
    });
  });
  router.get("/:id/invitation", requirePermission("user:read"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok && target.id !== actor.id) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const invitations = await db.query(
      `SELECT id, email, username, role_code, status, expires_at, sent_at, activated_at, revoked_at, attempt_count, last_error, created_at
       FROM user_invitations
       WHERE user_id = $1
       ORDER BY id DESC LIMIT 10`,
      [targetId]
    );
    const effective = invitations.map((inv) => ({
      ...inv,
      status: computeEffectiveInvitationStatus(target, inv)
    }));
    res.json({
      user: {
        id: target.id,
        username: target.username,
        email: target.email,
        fullName: target.full_name,
        roleCode: target.role_code,
        roleName: target.role_name,
        isActive: Boolean(target.is_active),
        invitationStatus: computeEffectiveInvitationStatus(target, invitations[0] || null),
        activatedAt: target.activated_at
      },
      invitations: effective
    });
  });
  router.post("/:id/resend-invitation", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    if (Boolean(target.is_active) && target.invitation_status === "ACTIVATED") {
      res.status(400).json({ detail: "This user account is already activated. Use Password Reset if the user needs to change credentials." });
      return;
    }
    const expHours = Math.max(1, Math.min(720, Number(req.body?.expirationHours || process.env.INVITATION_EXPIRY_HOURS || 72)));
    const expiresAt = new Date(Date.now() + expHours * 3600 * 1e3).toISOString();
    const rawToken = crypto7.randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(rawToken);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const prevCountRow = await db.queryOne(
      `SELECT COALESCE(MAX(attempt_count), 0) AS max_att FROM user_invitations WHERE user_id = $1`,
      [targetId]
    );
    const nextAttempt = Number(prevCountRow?.max_att || 0) + 1;
    const invId = await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND status IN ('PENDING','SENT','FAILED')`,
        [now, targetId]
      );
      await tx.execute(
        `UPDATE users SET is_active = 0, invitation_status = 'PENDING', updated_at = $1 WHERE id = $2`,
        [now, targetId]
      );
      return tx.insertReturningId(
        `INSERT INTO user_invitations (
          user_id, email, username, role_code, token_hash, status, expires_at, attempt_count, invited_by, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7, $8, $9, $9)`,
        [targetId, target.email, target.username, target.role_code, tokenHash, expiresAt, nextAttempt, actor.id, now]
      );
    });
    const baseAppUrl = resolveBaseAppUrl(req);
    const activationLink = `${baseAppUrl}/activate-account?token=${encodeURIComponent(rawToken)}`;
    const geoSummary = formatAssignmentsSummary(target.assignments);
    const emailRes = await sendUserInvitationEmail(db, {
      recipientEmail: target.email,
      recipientName: target.full_name,
      username: target.username,
      roleName: target.role_name,
      geoScope: geoSummary,
      activationLink,
      expiresAt,
      expirationHours: expHours,
      baseAppUrl,
      triggeredByUserId: actor.id,
      secretsToRedact: [rawToken]
    });
    const doneAt = (/* @__PURE__ */ new Date()).toISOString();
    const finalStatus = emailRes.ok ? "SENT" : "FAILED";
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations SET status = $1, sent_at = $2, last_error = $3, updated_at = $4 WHERE id = $5`,
        [finalStatus, emailRes.ok ? doneAt : null, emailRes.errorMessage || null, doneAt, invId]
      );
      await tx.execute(`UPDATE users SET invitation_status = $1, updated_at = $2 WHERE id = $3`, [finalStatus, doneAt, targetId]);
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: emailRes.ok ? "USER_INVITATION_RESENT" : "USER_INVITATION_RESEND_FAILED",
      entityType: "user_invitations",
      entityId: invId,
      afterState: { userId: targetId, email: target.email, invitationStatus: finalStatus, emailError: emailRes.errorMessage || null },
      req
    });
    res.json({
      ok: emailRes.ok,
      invitationId: invId,
      invitationStatus: finalStatus,
      emailSent: emailRes.ok,
      emailError: emailRes.errorMessage,
      expiresAt
    });
  });
  router.post("/:id/revoke-invitation", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    if (Boolean(target.is_active) && target.invitation_status === "ACTIVATED") {
      res.status(400).json({ detail: "Cannot revoke invitation for an already activated user. Use Deactivate instead." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND status IN ('PENDING','SENT','FAILED')`,
        [now, targetId]
      );
      await tx.execute(`UPDATE users SET is_active = 0, invitation_status = 'REVOKED', updated_at = $1 WHERE id = $2`, [now, targetId]);
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "USER_INVITATION_REVOKED",
      entityType: "users",
      entityId: targetId,
      afterState: { username: target.username, email: target.email },
      req
    });
    res.json({ ok: true, invitationStatus: "REVOKED" });
  });
  router.put("/:id", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const { fullName, phoneNumber, roleCode, assignments } = req.body ?? {};
    let nextRoleId = target.role_id;
    const nextRoleCode = roleCode ? String(roleCode) : target.role_code;
    if (roleCode) {
      const govError = validateActorRoleGovernance(actor, nextRoleCode);
      if (govError) {
        res.status(403).json({ detail: govError });
        return;
      }
      const role = await db.queryOne(`SELECT id FROM roles WHERE code = $1`, [nextRoleCode]);
      if (!role) {
        res.status(400).json({ detail: "Invalid role code." });
        return;
      }
      nextRoleId = role.id;
    }
    let normalizedAssignments = null;
    if (Array.isArray(assignments)) {
      const geoCheck = await normalizeAndValidateAssignments(db, actor, nextRoleCode, assignments);
      if (!geoCheck.ok) {
        res.status(geoCheck.status).json({ detail: geoCheck.detail });
        return;
      }
      normalizedAssignments = geoCheck.assignments;
    }
    await db.transaction(async (tx) => {
      const nextPhone = phoneNumber !== void 0 ? phoneNumber ? String(phoneNumber).trim() : null : target.phone_number;
      await tx.execute(
        `UPDATE users SET full_name = COALESCE($1, full_name), phone_number = $2, role_id = $3, updated_at = $4 WHERE id = $5`,
        [fullName ? String(fullName).trim() : null, nextPhone, nextRoleId, (/* @__PURE__ */ new Date()).toISOString(), targetId]
      );
      if (normalizedAssignments !== null) {
        await tx.execute(`DELETE FROM user_geographical_assignments WHERE user_id = $1`, [targetId]);
        for (const a of normalizedAssignments) {
          await tx.execute(
            `INSERT INTO user_geographical_assignments (user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, assigned_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [targetId, a.scopeLevel, a.regionId, a.zoneId, a.woredaId, a.settlementId, actor.id]
          );
        }
      }
    });
    const updatedTarget = await getTargetUserSnapshot(db, targetId);
    const roleOrGeoChanged = Boolean(roleCode && roleCode !== target.role_code) || normalizedAssignments !== null;
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: roleOrGeoChanged ? "USER_ROLE_GEO_UPDATED" : "USER_UPDATED",
      entityType: "users",
      entityId: targetId,
      beforeState: {
        username: target.username,
        previousRole: target.role_code,
        previousAssignments: target.assignments
      },
      afterState: {
        username: target.username,
        newRole: updatedTarget?.role_code ?? nextRoleCode,
        newAssignments: updatedTarget?.assignments ?? target.assignments,
        fullName: updatedTarget?.full_name
      },
      req
    });
    res.json({ ok: true, user: updatedTarget });
  });
  router.patch("/:id/status", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    if (targetId === actor.id) {
      res.status(400).json({ detail: "You cannot deactivate your own account." });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const { isActive } = req.body ?? {};
    const activeInt = isActive ? 1 : 0;
    if (activeInt === 1 && !String(target.password_hash || "").startsWith("scrypt:")) {
      res.status(400).json({
        detail: "This invited user has not completed account activation and password setup yet. Use Resend Invitation instead."
      });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(`UPDATE users SET is_active = $1, updated_at = $2 WHERE id = $3`, [activeInt, now, targetId]);
      if (!activeInt) {
        await tx.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [now, targetId]);
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: activeInt ? "USER_ACTIVATED" : "USER_DEACTIVATED",
      entityType: "users",
      entityId: targetId,
      beforeState: { username: target.username, roleCode: target.role_code, isActive: Boolean(target.is_active) },
      afterState: { username: target.username, roleCode: target.role_code, isActive: Boolean(activeInt) },
      req
    });
    res.json({ ok: true });
  });
  router.post("/:id/password-reset-token", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const rawToken = crypto7.randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
    await db.execute(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4)`,
      [targetId, sha256Hex(rawToken), expiresAt, actor.id]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "PASSWORD_RESET_TOKEN_ISSUED",
      entityType: "users",
      entityId: targetId,
      afterState: { targetUsername: target.username, targetRole: target.role_code },
      req
    });
    const baseAppUrl = (process.env.APP_URL || `${req.protocol}://${req.get("host") || "localhost:3000"}`).replace(/\/$/, "");
    void sendEmailNotification(db, {
      eventKey: "ADMIN_PASSWORD_RESET",
      recipients: [{ email: target.email, name: target.full_name }],
      variables: {
        user_name: target.full_name,
        username: target.username,
        reset_link: `${baseAppUrl}/?resetToken=${encodeURIComponent(rawToken)}`
      },
      secretsToRedact: [rawToken],
      triggeredByUserId: actor.id
    }).catch(() => void 0);
    res.json({ resetToken: rawToken, expiresAt, username: target.username });
  });
  router.get("/:id/sessions", requirePermission("user:read"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const sessions = await db.query(
      `SELECT id, ip_address, user_agent, created_at, expires_at, revoked_at
       FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [targetId]
    );
    res.json({ sessions });
  });
  router.post("/:id/sessions/revoke-all", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    await db.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [
      (/* @__PURE__ */ new Date()).toISOString(),
      targetId
    ]);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "USER_SESSIONS_REVOKED_ALL",
      entityType: "users",
      entityId: targetId,
      afterState: { targetUsername: target.username },
      req
    });
    res.json({ ok: true });
  });
  return router;
}

// server/routes/vaccines.ts
import express13 from "express";
function createVaccinesRouter(db) {
  const router = express13.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible("vaccines"));
  router.get("/inventory", requirePermission("vaccine:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const vaccineType = req.query.vaccineType ? String(req.query.vaccineType) : null;
    const flaggedOnly = req.query.flaggedOnly === "true";
    const params = [campaignId];
    let idx = 2;
    let where = "dr.campaign_id = $1";
    if (vaccineType) {
      where += ` AND vi.vaccine_type = $${idx++}`;
      params.push(vaccineType);
    }
    if (flaggedOnly) {
      where += " AND vi.discrepancy_flag = 1";
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const rows = await db.query(
      `SELECT vi.*, dr.woreda_id, dr.campaign_day_id, dr.status AS report_status,
              cd.day_number, cd.day_label, w.name AS woreda_name, z.name AS zone_name
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, vi.discrepancy_flag DESC, z.name, w.name`,
      [...params, ...scope.params]
    );
    const summary = await db.query(
      `SELECT vi.vaccine_type, vi.doses_per_vial,
              COALESCE(SUM(vi.vials_opening), 0) AS total_opening,
              COALESCE(SUM(vi.vials_received), 0) AS total_received,
              COALESCE(SUM(vi.vials_distributed), 0) AS total_distributed,
              COALESCE(SUM(vi.vials_used), 0) AS total_used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS total_partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS total_returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS total_broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS total_bad_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS total_lost,
              COALESCE(SUM(vi.vials_closing), 0) AS total_closing,
              SUM(vi.discrepancy_flag) AS discrepancy_count
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id").sql}
       GROUP BY vi.vaccine_type, vi.doses_per_vial`,
      [campaignId, ...buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id").params]
    );
    res.json({ inventory: rows, summary });
  });
  router.get("/transactions", requirePermission("vaccine:read"), async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const params = [campaignId];
    let idx = 2;
    let where = "vt.campaign_id = $1";
    if (woredaId) {
      where += ` AND vt.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    const scope = buildWoredaScopeFilter(user, idx, "w.id", "z.id", "z.region_id");
    const transactions = await db.query(
      `SELECT vt.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, u.full_name AS recorded_by_name
       FROM vaccine_transactions vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       LEFT JOIN users u ON u.id = vt.recorded_by
       WHERE ${where} AND ${scope.sql}
       ORDER BY vt.created_at DESC, vt.id DESC
       LIMIT 500`,
      [...params, ...scope.params]
    );
    res.json({ transactions });
  });
  router.post("/transactions", requirePermission("vaccine:manage"), async (req, res) => {
    const actor = req.authUser;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      vaccineType,
      txnType,
      vialsCount,
      batchNumber,
      expiryDate,
      vvmStage,
      referenceNote
    } = req.body ?? {};
    if (!campaignId || !woredaId || !vaccineType || !txnType || vialsCount == null) {
      res.status(400).json({ detail: "campaignId, woredaId, vaccineType, txnType, and vialsCount are required." });
      return;
    }
    if (!await canAccessWoreda(db, actor, Number(woredaId))) {
      res.status(403).json({ detail: "Geographical access denied for this Woreda." });
      return;
    }
    const inboundTypes = /* @__PURE__ */ new Set(["OPENING_BALANCE", "RECEIVED"]);
    const rawCount = Number(vialsCount);
    const delta = txnType === "ADJUSTMENT" ? rawCount : inboundTypes.has(String(txnType)) ? Math.abs(rawCount) : -Math.abs(rawCount);
    const id = await db.insertReturningId(
      `INSERT INTO vaccine_transactions (
        campaign_id, campaign_day_id, woreda_id, vaccine_type, txn_type, vials_delta,
        batch_number, expiry_date, vvm_stage, reference_note, recorded_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        String(vaccineType),
        String(txnType),
        delta,
        batchNumber ? String(batchNumber).trim() : null,
        expiryDate ? String(expiryDate) : null,
        vvmStage != null && vvmStage !== "" ? Number(vvmStage) : null,
        referenceNote ? String(referenceNote).trim() : null,
        actor.id
      ]
    );
    if (["BROKEN", "DAMAGED_VVM", "LOST"].includes(String(txnType)) && Math.abs(rawCount) > 0) {
      await notifyScopedReviewers(
        db,
        Number(woredaId),
        ["VACCINE_LOGISTICS_OFFICER", "ZONE_COORDINATOR", "REGIONAL_COORDINATOR"],
        "Vaccine Loss / Damage Logged",
        `${Math.abs(rawCount)} ${vaccineType} vials recorded as ${txnType}.`,
        "STOCKOUT",
        "vaccine_transactions",
        id,
        actor.id
      );
    }
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "VACCINE_TXN_CREATED",
      entityType: "vaccine_transactions",
      entityId: id,
      afterState: { woredaId, vaccineType, txnType, vialsDelta: delta },
      req
    });
    res.status(201).json({ id });
  });
  return router;
}

// server/routes/adminStructures.ts
import fs12 from "node:fs";
import express14 from "express";
import multer5 from "multer";
var csvUpload = multer5({
  storage: multer5.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});
function normalizeStructureCode(raw) {
  const up = String(raw || "").trim().toUpperCase();
  if (up === "NEW" || up === "NEW_OROMIA") return "NEW_OROMIA";
  if (up === "OLD" || up === "OLD_OROMIA") return "OLD_OROMIA";
  return null;
}
function normalizeNameForSuggestion(value) {
  return String(value || "").toLowerCase().replace(/\b(woreda|town|city|admin|administration|zone)\b/g, " ").replace(/[^a-z0-9]/g, "");
}
function createAdminStructuresRouter(db) {
  const router = express14.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.get("/perspective", async (_req, res) => {
    const state = await getAdminStructurePerspective(db);
    res.json(state);
  });
  router.put("/perspective", requirePermission("campaign:manage"), async (req, res) => {
    const actor = req.authUser;
    const raw = String(req.body?.perspective || "").trim().toUpperCase();
    if (raw !== "OLD" && raw !== "NEW") {
      res.status(400).json({ detail: 'perspective must be either "OLD" or "NEW".' });
      return;
    }
    const saved = await setAdminStructurePerspective(db, raw, actor.id);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "ADMIN_STRUCTURE_PERSPECTIVE_UPDATED",
      entityType: "system_settings",
      afterState: saved,
      req
    });
    res.json({ ok: true, ...saved });
  });
  router.get("/", async (_req, res) => {
    const structures = await db.query(`SELECT * FROM administrative_structures ORDER BY CASE WHEN code = 'NEW_OROMIA' THEN 0 ELSE 1 END, id`);
    const enriched = [];
    for (const st of structures) {
      const counts = await db.queryOne(
        `SELECT COUNT(*) AS total_units,
                COUNT(DISTINCT zone_town_city) AS zones_count,
                COUNT(DISTINCT administration) AS administrations_count,
                COUNT(DISTINCT woreda_name) AS woredas_distinct_count
         FROM administrative_structure_units
         WHERE structure_id = $1 AND is_active = 1`,
        [st.id]
      );
      let mappedCount = Number(counts?.total_units || 0);
      let unmappedCount = 0;
      let unmatchedCount = 0;
      if (st.code === "NEW_OROMIA") {
        const mCounts = await db.queryOne(
          `SELECT SUM(CASE WHEN m.mapping_status = 'CONFIRMED' AND m.old_woreda_id IS NOT NULL THEN 1 ELSE 0 END) AS confirmed,
                  SUM(CASE WHEN COALESCE(m.mapping_status, 'UNMAPPED') = 'UNMAPPED' THEN 1 ELSE 0 END) AS unmapped,
                  SUM(CASE WHEN m.mapping_status = 'UNMATCHED' THEN 1 ELSE 0 END) AS unmatched
           FROM administrative_structure_units u
           LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
           WHERE u.structure_id = $1 AND u.is_active = 1`,
          [st.id]
        );
        mappedCount = Number(mCounts?.confirmed || 0);
        unmappedCount = Number(mCounts?.unmapped || 0);
        unmatchedCount = Number(mCounts?.unmatched || 0);
      }
      enriched.push({
        id: Number(st.id),
        code: st.code,
        shortCode: st.code === "NEW_OROMIA" ? "NEW" : "OLD",
        name: st.name,
        description: st.description,
        version: st.version || (st.code === "NEW_OROMIA" ? "2026.1" : "OLD"),
        sourceChecksum: st.source_checksum || null,
        isSystemPreserved: Boolean(st.is_system_preserved),
        isActive: Boolean(st.is_active),
        updatedAt: st.updated_at,
        stats: {
          totalUnits: Number(counts?.total_units || 0),
          zonesCount: Number(counts?.zones_count || 0),
          administrationsCount: Number(counts?.administrations_count || 0),
          distinctWoredasCount: Number(counts?.woredas_distinct_count || 0),
          mappedCount,
          unmappedCount,
          unmatchedCount
        }
      });
    }
    res.json({ structures: enriched });
  });
  router.get("/compare", requireSuperAdmin, async (_req, res) => {
    const newStruct = await db.queryOne(
      `SELECT id, name FROM administrative_structures WHERE code = 'NEW_OROMIA'`
    );
    const oldStruct = await db.queryOne(
      `SELECT id, name FROM administrative_structures WHERE code = 'OLD_OROMIA'`
    );
    const newUnits = newStruct ? await db.query(
      `SELECT u.id, u.zone_town_city, u.administration, u.administration_full_name, u.woreda_name,
                  u.display_order, COALESCE(m.mapping_status, 'UNMAPPED') AS mapping_status,
                  m.old_woreda_id, m.notes AS mapping_notes,
                  ow.name AS mapped_old_woreda_name, oz.name AS mapped_old_zone_name
           FROM administrative_structure_units u
           LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
           LEFT JOIN woredas ow ON ow.id = m.old_woreda_id
           LEFT JOIN zones oz ON oz.id = ow.zone_id
           WHERE u.structure_id = $1 AND u.is_active = 1
           ORDER BY COALESCE(u.display_order, 9999), u.zone_town_city, u.administration, u.woreda_name`,
      [newStruct.id]
    ) : [];
    const oldWoredas = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE w.is_active = 1
       ORDER BY z.name, w.name`
    );
    const oldZones = await db.query(
      `SELECT id, name, zone_type FROM zones WHERE is_active = 1 ORDER BY name`
    );
    const oldByNorm = /* @__PURE__ */ new Map();
    for (const ow of oldWoredas) {
      const key = normalizeNameForSuggestion(ow.woreda_name);
      const list = oldByNorm.get(key) ?? [];
      list.push(ow);
      oldByNorm.set(key, list);
    }
    const mappedOldWoredaIds = new Set(
      newUnits.filter((u) => u.mapping_status === "CONFIRMED" && u.old_woreda_id != null).map((u) => Number(u.old_woreda_id))
    );
    const woredaNameCount = /* @__PURE__ */ new Map();
    for (const u of newUnits) {
      const arr = woredaNameCount.get(u.woreda_name) ?? [];
      arr.push(u);
      woredaNameCount.set(u.woreda_name, arr);
    }
    const duplicateWoredasAcrossNew = Array.from(woredaNameCount.entries()).filter(([, arr]) => arr.length > 1).map(([woredaName, occurrences]) => ({
      woredaName,
      occurrences: occurrences.map((o) => ({
        id: o.id,
        zoneTownCity: o.zone_town_city,
        administration: o.administration,
        administrationFullName: o.administration_full_name
      }))
    }));
    const unitsWithSuggestions = newUnits.map((u) => {
      const norm = normalizeNameForSuggestion(u.woreda_name);
      const candidates = oldByNorm.get(norm) ?? [];
      const exactCandidate = candidates.length === 1 ? {
        woredaId: candidates[0].woreda_id,
        woredaName: candidates[0].woreda_name,
        zoneName: candidates[0].zone_name
      } : null;
      return {
        ...u,
        exactCandidate
      };
    });
    const unmappedOldWoredas = oldWoredas.filter((ow) => !mappedOldWoredaIds.has(ow.woreda_id));
    res.json({
      summary: {
        newTotalUnits: newUnits.length,
        newZonesCount: new Set(newUnits.map((u) => u.zone_town_city)).size,
        newAdministrationsCount: new Set(newUnits.map((u) => u.administration)).size,
        newDistinctWoredasCount: woredaNameCount.size,
        oldZonesCount: oldZones.length,
        oldWoredasCount: oldWoredas.length,
        oldStructureUnitCount: oldStruct ? oldWoredas.length : 0,
        confirmedMappings: newUnits.filter((u) => u.mapping_status === "CONFIRMED" && u.old_woreda_id != null).length,
        unmappedNewUnits: newUnits.filter((u) => u.mapping_status === "UNMAPPED").length,
        unmatchedNewUnits: newUnits.filter((u) => u.mapping_status === "UNMATCHED").length,
        unmappedOldWoredasCount: unmappedOldWoredas.length
      },
      duplicateWoredasAcrossNew,
      newUnits: unitsWithSuggestions,
      oldWoredas,
      unmappedOldWoredas
    });
  });
  router.get("/imports", requireSuperAdmin, async (_req, res) => {
    const history = await db.query(
      `SELECT h.*, s.code AS structure_code, s.name AS structure_name,
              COALESCE(u.full_name, 'System Seed') AS imported_by_name
       FROM administrative_import_history h
       JOIN administrative_structures s ON s.id = h.structure_id
       LEFT JOIN users u ON u.id = h.imported_by
       ORDER BY h.created_at DESC, h.id DESC LIMIT 30`
    );
    res.json({ history });
  });
  router.post(
    "/new/validate",
    requireSuperAdmin,
    csvUpload.single("file"),
    async (req, res) => {
      let rawCsv = "";
      let fileName = NEW_OROMIA_CSV_FILENAME;
      if (req.file) {
        rawCsv = req.file.buffer.toString("utf8");
        fileName = req.file.originalname;
      } else if (req.body?.useBundled) {
        const csvPath = resolveBundledNewStructureCsvPath();
        if (!fs12.existsSync(csvPath)) {
          res.status(404).json({ detail: "Bundled Oromia aligned CSV file not found on server." });
          return;
        }
        rawCsv = fs12.readFileSync(csvPath, "utf8");
      } else {
        res.status(400).json({ detail: "Provide a CSV file upload or set useBundled=true." });
        return;
      }
      const report = parseAndValidateAdminStructureCsv(rawCsv, fileName);
      const { rows, ...summary } = report;
      res.json({
        validation: summary,
        previewRows: rows.slice(0, 30)
      });
    }
  );
  router.post(
    "/new/import",
    requireSuperAdmin,
    csvUpload.single("file"),
    async (req, res) => {
      const actor = req.authUser;
      let rawCsv = "";
      let fileName = NEW_OROMIA_CSV_FILENAME;
      if (req.file) {
        rawCsv = req.file.buffer.toString("utf8");
        fileName = req.file.originalname;
      } else if (req.body?.useBundled) {
        const csvPath = resolveBundledNewStructureCsvPath();
        if (!fs12.existsSync(csvPath)) {
          res.status(404).json({ detail: "Bundled Oromia aligned CSV file not found on server." });
          return;
        }
        rawCsv = fs12.readFileSync(csvPath, "utf8");
      } else {
        res.status(400).json({ detail: "Provide a CSV file upload or set useBundled=true." });
        return;
      }
      const result = await importNewStructureFromCsv(db, rawCsv, fileName, actor.id);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: result.validation.ok ? "ADMIN_STRUCTURE_CSV_IMPORTED" : "ADMIN_STRUCTURE_CSV_IMPORT_FAILED",
        entityType: "administrative_import_history",
        entityId: result.importHistoryId,
        afterState: {
          fileName,
          importedCount: result.importedCount,
          preservedMappingsCount: result.preservedMappingsCount,
          valid: result.validation.ok,
          errorRows: result.validation.errorRows
        },
        req
      });
      if (!result.validation.ok) {
        res.status(400).json({
          detail: `CSV validation failed with ${result.validation.errorRows} error(s). Existing records were preserved untouched.`,
          ...result
        });
        return;
      }
      res.json({ ok: true, ...result });
    }
  );
  router.put("/mappings", requireSuperAdmin, async (req, res) => {
    const actor = req.authUser;
    const { mappings } = req.body ?? {};
    if (!Array.isArray(mappings) || mappings.length === 0) {
      res.status(400).json({ detail: "mappings array is required." });
      return;
    }
    const newStruct = await db.queryOne(
      `SELECT id FROM administrative_structures WHERE code = 'NEW_OROMIA'`
    );
    if (!newStruct) {
      res.status(404).json({ detail: "New Oromia Administrative Structure is not initialized." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let updatedCount = 0;
    try {
      await db.transaction(async (tx) => {
        for (const item of mappings) {
          const newUnitId = Number(item?.newUnitId);
          const status = String(item?.mappingStatus || "UNMAPPED").toUpperCase();
          const oldWoredaId = item?.oldWoredaId != null && item.oldWoredaId !== "" ? Number(item.oldWoredaId) : null;
          const notes = item?.notes ? String(item.notes).trim() : null;
          if (!newUnitId || !["UNMAPPED", "CONFIRMED", "UNMATCHED"].includes(status)) {
            throw new Error(`Invalid mapping entry for newUnitId=${newUnitId}, status=${status}.`);
          }
          const unitRow = await tx.queryOne(
            `SELECT id FROM administrative_structure_units WHERE id = $1 AND structure_id = $2`,
            [newUnitId, newStruct.id]
          );
          if (!unitRow) {
            throw new Error(`New structure unit id=${newUnitId} not found.`);
          }
          if (status === "CONFIRMED") {
            if (!oldWoredaId) {
              throw new Error(`An Old Woreda selection is required when confirming mapping for unit id=${newUnitId}.`);
            }
            const oldW = await tx.queryOne(`SELECT id FROM woredas WHERE id = $1`, [oldWoredaId]);
            if (!oldW) {
              throw new Error(`Old Woreda id=${oldWoredaId} not found.`);
            }
          }
          const existing = await tx.queryOne(
            `SELECT id FROM administrative_unit_mappings WHERE new_unit_id = $1`,
            [newUnitId]
          );
          if (existing) {
            await tx.execute(
              `UPDATE administrative_unit_mappings
               SET old_woreda_id = $1, mapping_status = $2, notes = $3, mapped_by = $4, updated_at = $5
               WHERE id = $6`,
              [status === "CONFIRMED" ? oldWoredaId : null, status, notes, actor.id, now, existing.id]
            );
          } else {
            await tx.execute(
              `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, notes, mapped_by, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $6)`,
              [newUnitId, status === "CONFIRMED" ? oldWoredaId : null, status, notes, actor.id, now]
            );
          }
          updatedCount++;
        }
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Failed to update administrative mappings." });
      return;
    }
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "ADMIN_STRUCTURE_MAPPING_UPDATED",
      entityType: "administrative_unit_mappings",
      afterState: { updatedCount },
      req
    });
    res.json({ ok: true, updatedCount });
  });
  router.get("/:code/hierarchy", async (req, res) => {
    const user = req.authUser;
    const canonicalCode = normalizeStructureCode(String(req.params.code || ""));
    if (!canonicalCode) {
      res.status(400).json({ detail: "Invalid structure code. Use NEW or OLD." });
      return;
    }
    const structure = await db.queryOne(`SELECT id, code, name, description, is_system_preserved FROM administrative_structures WHERE code = $1`, [canonicalCode]);
    if (!structure) {
      res.status(404).json({ detail: `Structure ${canonicalCode} not found.` });
      return;
    }
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;
    if (canonicalCode === "OLD_OROMIA") {
      const params2 = [structure.id];
      let idx2 = 2;
      let where2 = `asu.structure_id = $1 AND asu.is_active = 1`;
      if (zoneTownCity) {
        where2 += ` AND asu.zone_town_city = $${idx2++}`;
        params2.push(zoneTownCity);
      }
      if (administration) {
        where2 += ` AND asu.administration = $${idx2++}`;
        params2.push(administration);
      }
      const scope = buildWoredaScopeFilter(user, idx2, "asu.old_woreda_id", "asu.old_zone_id", "oz.region_id");
      const units2 = await db.query(
        `SELECT asu.id, asu.zone_town_city, asu.administration, asu.administration_full_name, asu.woreda_name,
                asu.old_zone_id, asu.old_woreda_id, 'CONFIRMED' AS mapping_status,
                oz.name AS old_zone_name, ow.name AS old_woreda_name
         FROM administrative_structure_units asu
         LEFT JOIN woredas ow ON ow.id = asu.old_woreda_id
         LEFT JOIN zones oz ON oz.id = asu.old_zone_id
         WHERE ${where2} AND ${scope.sql}
         ORDER BY asu.zone_town_city, COALESCE(asu.display_order, 9999), asu.woreda_name`,
        [...params2, ...scope.params]
      );
      const zoneTownCities2 = Array.from(new Set(units2.map((u) => String(u.zone_town_city)))).sort();
      const administrations2 = Array.from(
        new Map(
          units2.map((u) => [String(u.administration), { code: String(u.administration), fullName: String(u.administration_full_name), zoneTownCity: String(u.zone_town_city) }])
        ).values()
      );
      res.json({ structure, units: units2, zoneTownCities: zoneTownCities2, administrations: administrations2 });
      return;
    }
    const params = [structure.id];
    let idx = 2;
    let where = `asu.structure_id = $1 AND asu.is_active = 1`;
    if (zoneTownCity) {
      where += ` AND asu.zone_town_city = $${idx++}`;
      params.push(zoneTownCity);
    }
    if (administration) {
      where += ` AND asu.administration = $${idx++}`;
      params.push(administration);
    }
    let scopeSql = "1=1";
    let scopeParams = [];
    if (!isNationalOrSuper(user)) {
      const scope = buildWoredaScopeFilter(user, idx, "m.old_woreda_id", "ow.zone_id", "oz.region_id");
      scopeSql = `(m.mapping_status = 'CONFIRMED' AND ${scope.sql})`;
      scopeParams = scope.params;
    }
    const units = await db.query(
      `SELECT asu.id, asu.zone_town_city, asu.administration, asu.administration_full_name, asu.woreda_name,
              asu.display_order, COALESCE(m.mapping_status, 'UNMAPPED') AS mapping_status,
              m.old_woreda_id, ow.name AS mapped_old_woreda_name, oz.name AS mapped_old_zone_name
       FROM administrative_structure_units asu
       LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = asu.id
       LEFT JOIN woredas ow ON ow.id = m.old_woreda_id
       LEFT JOIN zones oz ON oz.id = ow.zone_id
       WHERE ${where} AND ${scopeSql}
       ORDER BY COALESCE(asu.display_order, 9999), asu.zone_town_city, asu.administration, asu.woreda_name`,
      [...params, ...scopeParams]
    );
    const zoneTownCities = Array.from(new Set(units.map((u) => String(u.zone_town_city))));
    const administrations = Array.from(
      new Map(
        units.map((u) => [
          String(u.administration),
          {
            code: String(u.administration),
            fullName: String(u.administration_full_name),
            zoneTownCity: String(u.zone_town_city)
          }
        ])
      ).values()
    );
    res.json({ structure, units, zoneTownCities, administrations });
  });
  return router;
}

// server.ts
function getAllowedCorsOrigins() {
  const raw = process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || "";
  const parsed = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (process.env.APP_URL) parsed.push(process.env.APP_URL.trim());
  return Array.from(new Set(parsed));
}
async function startServer() {
  if (process.env.TIMEZONE) {
    process.env.TZ = process.env.TIMEZONE;
  }
  const db = await initDb();
  await ensureSchema(db);
  await seedDatabase(db);
  const app = express15();
  app.set("trust proxy", 1);
  app.use(express15.json({ limit: `${Math.max(10, Number(process.env.MAX_UPLOAD_SIZE_MB || 25))}mb` }));
  const allowedOrigins = getAllowedCorsOrigins();
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type,X-Requested-With");
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  const mountApi = (prefix) => {
    app.get(`${prefix}/health`, (_req, res) => {
      res.json({
        status: "ok",
        app: process.env.APP_NAME || "OHB-PCMS",
        env: process.env.APP_ENV || process.env.NODE_ENV || "development",
        dialect: db.dialect,
        timezone: process.env.TIMEZONE || "Africa/Addis_Ababa",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    });
    app.use(`${prefix}/auth`, createAuthRouter(db));
    app.use(`${prefix}/users`, createUsersRouter(db));
    app.use(`${prefix}/geography`, createGeographyRouter(db));
    app.use(`${prefix}/campaigns`, createCampaignsRouter(db));
    app.use(`${prefix}/reports`, createReportsRouter(db));
    app.use(`${prefix}/vaccines`, createVaccinesRouter(db));
    app.use(`${prefix}/security-areas`, createSecurityAreasRouter(db));
    app.use(`${prefix}/surveillance`, createSurveillanceRouter(db));
    app.use(`${prefix}/zero-dose`, createZeroDoseRouter(db));
    app.use(`${prefix}/operations`, createTeamsAndSocMobRouter(db));
    app.use(`${prefix}/imports`, createImportsRouter(db));
    app.use(`${prefix}/excel-sync`, createExcelSyncRouter(db));
    app.use(`${prefix}/admin`, createAdminRouter(db));
    app.use(`${prefix}/smtp`, createSmtpRouter(db));
    app.use(`${prefix}/branding`, createBrandingRouter(db));
    app.use(`${prefix}/admin-structures`, createAdminStructuresRouter(db));
  };
  app.use(["/api", "/api/v1"], (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    next();
  });
  mountApi("/api/v1");
  mountApi("/api");
  app.use("/api", (err, _req, res, _next) => {
    if (process.env.DEBUG === "true") {
      console.error("[API Error]", err);
    }
    res.status(500).json({ detail: "An internal server error occurred while processing your request." });
  });
  const standaloneBackend = process.env.BACKEND_MODE === "standalone";
  if (!standaloneBackend) {
    if (process.env.NODE_ENV !== "production") {
      const hmrDisabled = process.env.ENABLE_HMR !== "true";
      if (hmrDisabled) {
        app.get("/@vite/client", (_req, res) => {
          res.type("application/javascript").send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay {
  constructor(err) {
    if (err && console && console.error) console.error('[Vite Error]', err);
  }
}
`);
        });
      }
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          ...hmrDisabled ? { hmr: false, ws: false } : {}
        },
        appType: "spa"
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path11.resolve(process.cwd(), "dist");
      app.use(
        express15.static(distDir, {
          setHeaders(res, filePath) {
            if (filePath.endsWith("index.html") || filePath.endsWith(".csv")) {
              res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
            }
          }
        })
      );
      app.get("*", (_req, res) => {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        res.sendFile(path11.join(distDir, "index.html"));
      });
    }
  }
  const host = standaloneBackend ? process.env.BACKEND_HOST || "127.0.0.1" : "0.0.0.0";
  const port = standaloneBackend ? Number(process.env.BACKEND_PORT || 4949) : Number(process.env.PORT || 3e3);
  startScheduledBackupWorker(db);
  app.listen(port, host, () => {
    console.log(
      `${process.env.APP_NAME || "OHB-PCMS"} server running on http://${host}:${port} (env=${process.env.APP_ENV || "development"}, db=${db.dialect})`
    );
  });
}
startServer().catch((err) => {
  console.error("Failed to start OHB-PCMS server:", err);
  process.exit(1);
});
