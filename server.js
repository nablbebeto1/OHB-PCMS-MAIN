// server.ts
import "dotenv/config";
import express11 from "express";
import path3 from "node:path";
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
function getDb() {
  if (singletonDb) return singletonDb;
  const hasPg = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
  if (hasPg) {
    const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : new Pool({
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT || 5432),
      database: process.env.PGDATABASE || "ohb_pcms",
      user: process.env.PGUSER || "ohb_pcms_user",
      password: process.env.PGPASSWORD
    });
    singletonDb = new PostgresDbClient(pool);
  } else {
    const sqlitePath = path.resolve(process.cwd(), "data", "ohb_pcms.db");
    singletonDb = new SqliteDbClient(sqlitePath);
  }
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
  last_login_at TEXT,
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

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  campaign_year INTEGER NOT NULL,
  round_number INTEGER NOT NULL,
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
CREATE INDEX IF NOT EXISTS ix_audit_logs_created
  ON audit_logs (created_at DESC);
`;
var POSTGRES_SCHEMA_SQL = SQLITE_SCHEMA_SQL.replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, "BIGSERIAL PRIMARY KEY").replace(/INTEGER REFERENCES/g, "BIGINT REFERENCES").replace(/INTEGER NOT NULL REFERENCES/g, "BIGINT NOT NULL REFERENCES").replace(/INTEGER UNIQUE REFERENCES/g, "BIGINT UNIQUE REFERENCES").replace(/REAL/g, "DOUBLE PRECISION").replace(/DEFAULT \(datetime\('now'\)\)/g, "DEFAULT NOW()");
async function ensureSchema(db) {
  const ddl = db.dialect === "postgres" ? POSTGRES_SCHEMA_SQL : SQLITE_SCHEMA_SQL;
  await db.execRaw(ddl);
}

// server/db/seed.ts
import fs2 from "node:fs";
import path2 from "node:path";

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
import jwt from "jsonwebtoken";
var FALLBACK_JWT_SECRET = crypto.randomBytes(32).toString("hex");
function getJwtSecret() {
  const configured = process.env.JWT_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : FALLBACK_JWT_SECRET;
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
    { expiresIn: "2h" }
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
  ["settings:manage", "settings", "manage"]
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
    "settings:manage"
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
    "user:read"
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
    "user:read"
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
    "user:manage"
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
    "import_export:export"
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
    "import_export:export"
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
    "import_export:export"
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
    "import_export:export"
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
    "import_export:export"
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
    "import_export:export"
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
    "audit:read"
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
  const regionCount = await db.queryOne("SELECT COUNT(*) AS cnt FROM regions");
  if (Number(regionCount?.cnt ?? 0) > 0) {
    return;
  }
  const csvPath = path2.resolve(
    process.cwd(),
    "public",
    "assets",
    "aistudio",
    "Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv"
  );
  if (!fs2.existsSync(csvPath)) {
    throw new Error(`Missing baseline CSV dataset at ${csvPath}`);
  }
  const rawCsv = fs2.readFileSync(csvPath, "utf-8");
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
}

// server/routes/auth.ts
import crypto2 from "node:crypto";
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
function setRefreshCookie(res, token) {
  const maxAge = 7 * 24 * 60 * 60;
  res.setHeader(
    "Set-Cookie",
    `ohb_refresh=${encodeURIComponent(token)}; Path=/api/v1/auth; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}
function clearRefreshCookie(res) {
  res.setHeader(
    "Set-Cookie",
    "ohb_refresh=; Path=/api/v1/auth; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned"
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
    const jti = crypto2.randomUUID();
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
    setRefreshCookie(res, refreshToken);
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
      clearRefreshCookie(res);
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
      clearRefreshCookie(res);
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
      clearRefreshCookie(res);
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
        assignments
      }
    });
  });
  router.post("/logout", requireAuth, async (req, res) => {
    const user = req.authUser;
    await db.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE jti = $2`, [(/* @__PURE__ */ new Date()).toISOString(), user.jti]);
    clearRefreshCookie(res);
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
      `SELECT * FROM campaigns ORDER BY campaign_year DESC, round_number DESC, id DESC`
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
    res.json({
      campaigns: campaigns.map((c) => ({
        ...c,
        vaccines_used: JSON.parse(String(c.vaccines_used_json || '["nOPV2","bOPV"]')),
        include_60_120m_in_total: Boolean(c.include_60_120m_in_total),
        include_lost_in_wastage: Boolean(c.include_lost_in_wastage),
        days: daysMap.get(Number(c.id)) ?? []
      }))
    });
  });
  router.post("/", requirePermission("campaign:manage"), async (req, res) => {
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
    const campaignId = await db.transaction(async (tx) => {
      const cid = await tx.insertReturningId(
        `INSERT INTO campaigns (
          code, name, campaign_year, round_number, vaccines_used_json,
          nopv2_doses_per_vial, bopv_doses_per_vial, total_days, target_divisor_days,
          include_60_120m_in_total, include_lost_in_wastage, wastage_alert_threshold_pct,
          start_date, end_date, status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'PLANNED', $15)`,
        [
          String(code).trim(),
          String(name).trim(),
          Number(campaignYear),
          Number(roundNumber),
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
      const woredas = await tx.query(`SELECT id FROM woredas WHERE is_active = 1`);
      for (const w of woredas) {
        await tx.execute(
          `INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target, created_by)
           VALUES ($1, $2, 0, $3)`,
          [cid, w.id, actor.id]
        );
      }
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
  router.put("/:id", requirePermission("campaign:manage"), async (req, res) => {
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
  router.put("/:id/days", requirePermission("campaign:manage"), async (req, res) => {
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
  router.get("/:id/targets", requirePermission("campaign:read"), async (req, res) => {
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
  router.put("/:id/targets", requirePermission("target:manage"), async (req, res) => {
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
import express5 from "express";
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import multer from "multer";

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
var upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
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
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(file.buffer);
        wb.eachSheet((ws) => {
          sheetsSet.add(ws.name);
          const colLetters = [];
          const maxCols = Math.min(ws.columnCount || 57, 65);
          for (let c = 1; c <= maxCols; c++) {
            const colName = `column_${ExcelJS.Workbook.prototype ? "" : ""}${ws.getColumn(c).letter}`;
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
  router.get("/export", requirePermission("import_export:export"), async (req, res) => {
    const user = req.authUser;
    const format = String(req.query.format || "xlsx").toLowerCase();
    const campaignId = Number(req.query.campaignId || 1);
    const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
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
       WHERE w.is_active = 1 AND ${scope.sql}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...scope.params]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: `EXPORT_${format.toUpperCase()}`,
      entityType: "campaigns",
      entityId: campaignId,
      afterState: { rowCount: rows.length },
      req
    });
    if (format === "csv") {
      const headers = ["Zone", "Woreda", "Planned Target", "Days Reported", "0-11m", "12-59m", "Total 0-59m", "60-120m", "Zero-Dose Vacc", "Under-Vacc", "HH Visited"];
      const lines = [headers.join(",")];
      for (const r of rows) {
        const t059 = Number(r.age_0_11m) + Number(r.age_12_59m);
        lines.push(
          [
            `"${String(r.zone_name).replace(/"/g, '""')}"`,
            `"${String(r.woreda_name).replace(/"/g, '""')}"`,
            r.planned_target,
            r.days_reported,
            r.age_0_11m,
            r.age_12_59m,
            t059,
            r.age_60_120m,
            r.zero_dose_vaccinated,
            r.under_vacc_vaccinated,
            r.households_visited
          ].join(",")
        );
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="ohb_pcms_campaign_${campaignId}_summary.csv"`);
      res.send(lines.join("\n"));
      return;
    }
    if (format === "pdf") {
      const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
      doc.setFontSize(14);
      doc.text("Oromia Health Bureau (OHB) \u2014 Polio Campaign Summary Report", 40, 38);
      doc.setFontSize(9);
      doc.text(`Campaign ID: ${campaignId} | Generated: ${(/* @__PURE__ */ new Date()).toISOString()} | Records: ${rows.length}`, 40, 54);
      autoTable(doc, {
        startY: 66,
        head: [["Zone", "Woreda", "Target", "Days", "0-11m", "12-59m", "Total 0-59m", "60-120m", "Zero-Dose", "Under-Vacc", "HH Visited"]],
        body: rows.map((r) => [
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
        ]),
        styles: { fontSize: 7.5 },
        headStyles: { fillColor: [13, 110, 82] }
      });
      const pdfBytes = Buffer.from(doc.output("arraybuffer"));
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="ohb_pcms_campaign_${campaignId}_summary.pdf"`);
      res.send(pdfBytes);
      return;
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Campaign Summary");
    ws.addRow(["Zone", "Woreda", "Planned Target", "Days Reported", "0-11m", "12-59m", "Total 0-59m", "60-120m", "Zero-Dose Vacc", "Under-Vacc", "HH Visited"]);
    for (const r of rows) {
      const t059 = Number(r.age_0_11m) + Number(r.age_12_59m);
      ws.addRow([
        String(r.zone_name),
        String(r.woreda_name),
        Number(r.planned_target),
        Number(r.days_reported),
        Number(r.age_0_11m),
        Number(r.age_12_59m),
        t059,
        Number(r.age_60_120m),
        Number(r.zero_dose_vaccinated),
        Number(r.under_vacc_vaccinated),
        Number(r.households_visited)
      ]);
    }
    const buf = await wb.xlsx.writeBuffer();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="ohb_pcms_campaign_${campaignId}_summary.xlsx"`);
    res.send(Buffer.from(buf));
  });
  return router;
}

// server/routes/modules.ts
import express6 from "express";
function createZeroDoseRouter(db) {
  const router = express6.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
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
  router.get("/dashboard", async (req, res) => {
    const user = req.authUser;
    const campaignId = Number(req.query.campaignId || 1);
    const scope = buildWoredaScopeFilter(user, 2, "w.id", "z.id", "z.region_id");
    const geoTotals = await db.queryOne(
      `SELECT COUNT(DISTINCT w.id) AS total_woredas,
              COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       WHERE w.is_active = 1 AND ${scope.sql}`,
      [campaignId, ...scope.params]
    );
    const vaccTotals = await db.queryOne(
      `SELECT COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              SUM(CASE WHEN dr.status IN ('SUBMITTED', 'UNDER_REVIEW') THEN 1 ELSE 0 END) AS submitted_reports,
              COALESCE(SUM(
                vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
              ), 0) AS total_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS total_60_120m
       FROM daily_reports dr
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${scope.sql}`,
      [campaignId, ...scope.params]
    );
    const dailyTrend = await db.query(
      `SELECT cd.id AS campaign_day_id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COUNT(DISTINCT dr.id) AS reports_submitted,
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
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${scope.sql})
       GROUP BY cd.id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type
       ORDER BY cd.day_number`,
      [campaignId, ...scope.params]
    );
    const securitySummary = await db.query(
      `SELECT saa.accessibility_status, COUNT(*) AS count, COALESCE(SUM(saa.unreached_population), 0) AS unreached_population
       FROM security_affected_areas saa
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${scope.sql}
       GROUP BY saa.accessibility_status`,
      [campaignId, ...scope.params]
    );
    const surveillanceSummary = await db.query(
      `SELECT sa.alert_type, COALESCE(SUM(sa.alert_count), 0) AS total_alerts,
              SUM(CASE WHEN sa.status = 'OPEN' THEN 1 ELSE 0 END) AS open_records
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${scope.sql}
       GROUP BY sa.alert_type`,
      [campaignId, ...scope.params]
    );
    const zonePerformance = await db.query(
      `SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE(SUM(ct.total_planned_target), 0) AS planned_target,
              COALESCE(SUM(
                vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
              ), 0) AS vaccinated_0_59m
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${scope.sql}
       GROUP BY z.id, z.name
       ORDER BY z.name`,
      [campaignId, ...scope.params]
    );
    res.json({
      kpis: {
        totalWoredas: Number(geoTotals?.total_woredas || 0),
        totalPlannedTarget: Number(geoTotals?.total_planned_target || 0),
        totalReports: Number(vaccTotals?.total_reports || 0),
        approvedReports: Number(vaccTotals?.approved_reports || 0),
        pendingReviewReports: Number(vaccTotals?.submitted_reports || 0),
        totalVaccinated0_59m: Number(vaccTotals?.total_0_59m || 0),
        totalVaccinated60_120m: Number(vaccTotals?.total_60_120m || 0)
      },
      dailyTrend,
      securitySummary,
      surveillanceSummary,
      zonePerformance
    });
  });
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
  router.get("/audit-logs", requirePermission("audit:read"), async (req, res) => {
    const actionFilter = req.query.action ? String(req.query.action) : null;
    const logs = actionFilter ? await db.query(`SELECT * FROM audit_logs WHERE action = $1 ORDER BY created_at DESC LIMIT 200`, [actionFilter]) : await db.query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`);
    res.json({ logs });
  });
  router.get("/settings", requirePermission("campaign:read"), async (_req, res) => {
    const settings = await db.query(`SELECT * FROM system_settings ORDER BY key`);
    res.json({ settings });
  });
  router.put("/settings", requirePermission("settings:manage"), async (req, res) => {
    const actor = req.authUser;
    const { updates } = req.body ?? {};
    if (!Array.isArray(updates)) {
      res.status(400).json({ detail: "updates array is required." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    for (const u of updates) {
      await db.execute(
        `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = $4`,
        [JSON.stringify(u.value), actor.id, now, String(u.key)]
      );
    }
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

// server/routes/securityAreas.ts
import express7 from "express";
function createSecurityAreasRouter(db) {
  const router = express7.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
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

// server/routes/surveillance.ts
import express8 from "express";
function createSurveillanceRouter(db) {
  const router = express8.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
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
import crypto3 from "node:crypto";
import express9 from "express";
function createUsersRouter(db) {
  const router = express9.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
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
              r.code AS role_code, r.name AS role_name, u.is_active, u.last_login_at, u.created_at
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
    const assignMap = /* @__PURE__ */ new Map();
    for (const a of assignments) {
      const list = assignMap.get(a.user_id) ?? [];
      list.push(a);
      assignMap.set(a.user_id, list);
    }
    let enriched = users.map((u) => ({
      ...u,
      is_active: Boolean(u.is_active),
      assignments: assignMap.get(u.id) ?? []
    }));
    if (!isNationalOrSuper(user)) {
      const myZones = new Set(user.assignments.map((a) => a.zone_id).filter(Boolean));
      const myWoredas = new Set(user.assignments.map((a) => a.woreda_id).filter(Boolean));
      const myRegions = new Set(user.assignments.map((a) => a.region_id).filter(Boolean));
      enriched = enriched.filter(
        (u) => u.assignments.some(
          (a) => a.region_id && myRegions.has(a.region_id) || a.zone_id && myZones.has(a.zone_id) || a.woreda_id && myWoredas.has(a.woreda_id)
        )
      );
    }
    res.json({ users: enriched });
  });
  router.post("/", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const { username, email, fullName, phoneNumber, password, roleCode, assignments } = req.body ?? {};
    if (!username || !email || !fullName || !password || String(password).length < 8 || !roleCode) {
      res.status(400).json({ detail: "Username, email, fullName, roleCode, and password (min 8 chars) are required." });
      return;
    }
    if (roleCode === "SUPER_ADMIN" && actor.roleCode !== "SUPER_ADMIN") {
      res.status(403).json({ detail: "Only a Super Administrator can create another Super Administrator." });
      return;
    }
    const role = await db.queryOne(`SELECT id FROM roles WHERE code = $1`, [String(roleCode)]);
    if (!role) {
      res.status(400).json({ detail: `Unknown role code: ${roleCode}` });
      return;
    }
    const existing = await db.queryOne(
      `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)`,
      [String(username).trim(), String(email).trim()]
    );
    if (existing) {
      res.status(409).json({ detail: "Username or email already exists." });
      return;
    }
    const assignList = Array.isArray(assignments) ? assignments : [];
    if (roleCode !== "SUPER_ADMIN" && assignList.length === 0) {
      res.status(400).json({ detail: "At least one geographical assignment is required for this role." });
      return;
    }
    const newUserId = await db.transaction(async (tx) => {
      const uid = await tx.insertReturningId(
        `INSERT INTO users (username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password)
         VALUES ($1, $2, $3, $4, $5, $6, 1, 1)`,
        [
          String(username).trim(),
          String(email).trim().toLowerCase(),
          String(fullName).trim(),
          phoneNumber ? String(phoneNumber).trim() : null,
          hashPassword(String(password)),
          role.id
        ]
      );
      for (const a of assignList) {
        await tx.execute(
          `INSERT INTO user_geographical_assignments (user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, assigned_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            uid,
            a.scopeLevel,
            a.regionId ?? null,
            a.zoneId ?? null,
            a.woredaId ?? null,
            a.settlementId ?? null,
            actor.id
          ]
        );
      }
      return uid;
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "USER_CREATED",
      entityType: "users",
      entityId: newUserId,
      afterState: { username, roleCode, assignments: assignList },
      req
    });
    res.status(201).json({ id: newUserId });
  });
  router.put("/:id", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await db.queryOne(
      `SELECT id, username, role_id, is_active FROM users WHERE id = $1`,
      [targetId]
    );
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const { fullName, phoneNumber, roleCode, assignments } = req.body ?? {};
    let nextRoleId = target.role_id;
    if (roleCode) {
      if (roleCode === "SUPER_ADMIN" && actor.roleCode !== "SUPER_ADMIN") {
        res.status(403).json({ detail: "Only Super Administrator can assign SUPER_ADMIN role." });
        return;
      }
      const role = await db.queryOne(`SELECT id FROM roles WHERE code = $1`, [String(roleCode)]);
      if (!role) {
        res.status(400).json({ detail: "Invalid role code." });
        return;
      }
      nextRoleId = role.id;
    }
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE users SET full_name = COALESCE($1, full_name), phone_number = $2, role_id = $3, updated_at = $4 WHERE id = $5`,
        [fullName ? String(fullName).trim() : null, phoneNumber ? String(phoneNumber).trim() : null, nextRoleId, (/* @__PURE__ */ new Date()).toISOString(), targetId]
      );
      if (Array.isArray(assignments)) {
        await tx.execute(`DELETE FROM user_geographical_assignments WHERE user_id = $1`, [targetId]);
        for (const a of assignments) {
          await tx.execute(
            `INSERT INTO user_geographical_assignments (user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, assigned_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              targetId,
              a.scopeLevel,
              a.regionId ?? null,
              a.zoneId ?? null,
              a.woredaId ?? null,
              a.settlementId ?? null,
              actor.id
            ]
          );
        }
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: "USER_UPDATED",
      entityType: "users",
      entityId: targetId,
      beforeState: target,
      afterState: { fullName, phoneNumber, roleCode, assignments },
      req
    });
    res.json({ ok: true });
  });
  router.patch("/:id/status", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    if (targetId === actor.id) {
      res.status(400).json({ detail: "You cannot deactivate your own account." });
      return;
    }
    const { isActive } = req.body ?? {};
    const activeInt = isActive ? 1 : 0;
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
      afterState: { isActive: Boolean(activeInt) },
      req
    });
    res.json({ ok: true });
  });
  router.post("/:id/password-reset-token", requirePermission("user:manage"), async (req, res) => {
    const actor = req.authUser;
    const targetId = Number(req.params.id);
    const target = await db.queryOne(`SELECT id, username FROM users WHERE id = $1`, [targetId]);
    if (!target) {
      res.status(404).json({ detail: "User not found." });
      return;
    }
    const rawToken = crypto3.randomBytes(24).toString("base64url");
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
      req
    });
    res.json({ resetToken: rawToken, expiresAt, username: target.username });
  });
  router.get("/:id/sessions", requirePermission("user:read"), async (req, res) => {
    const targetId = Number(req.params.id);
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
      req
    });
    res.json({ ok: true });
  });
  return router;
}

// server/routes/vaccines.ts
import express10 from "express";
function createVaccinesRouter(db) {
  const router = express10.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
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

// server.ts
async function startServer() {
  const db = getDb();
  await ensureSchema(db);
  await seedDatabase(db);
  const app = express11();
  app.set("trust proxy", 1);
  app.use(express11.json({ limit: "10mb" }));
  app.get("/api/v1/health", (_req, res) => {
    res.json({ status: "ok", dialect: db.dialect, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  app.use("/api/v1/auth", createAuthRouter(db));
  app.use("/api/v1/users", createUsersRouter(db));
  app.use("/api/v1/geography", createGeographyRouter(db));
  app.use("/api/v1/campaigns", createCampaignsRouter(db));
  app.use("/api/v1/reports", createReportsRouter(db));
  app.use("/api/v1/vaccines", createVaccinesRouter(db));
  app.use("/api/v1/security-areas", createSecurityAreasRouter(db));
  app.use("/api/v1/surveillance", createSurveillanceRouter(db));
  app.use("/api/v1/zero-dose", createZeroDoseRouter(db));
  app.use("/api/v1/operations", createTeamsAndSocMobRouter(db));
  app.use("/api/v1/imports", createImportsRouter(db));
  app.use("/api/v1/admin", createAdminRouter(db));
  app.use("/api", (err, _req, res, _next) => {
    console.error("[API Error]", err);
    res.status(500).json({ detail: "An internal server error occurred while processing your request." });
  });
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path3.resolve(process.cwd(), "dist");
    app.use(express11.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path3.join(distDir, "index.html"));
    });
  }
  const port = Number(process.env.PORT || 3e3);
  app.listen(port, "0.0.0.0", () => {
    console.log(`OHB-PCMS server running on http://0.0.0.0:${port} (db=${db.dialect})`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start OHB-PCMS server:", err);
  process.exit(1);
});
