import type { DbClient } from './client.ts';

const SQLITE_SCHEMA_SQL = `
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
  triggered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS smtp_configurations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL DEFAULT 587 CHECK (smtp_port BETWEEN 1 AND 65535),
  encryption TEXT NOT NULL DEFAULT 'STARTTLS' CHECK (encryption IN ('NONE','SSL_TLS','STARTTLS')),
  smtp_username TEXT,
  smtp_password_encrypted TEXT,
  sender_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau – OHB-PCMS',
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
  sender_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau – OHB-PCMS',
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
  full_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau · Polio Campaign Management System',
  short_name TEXT NOT NULL DEFAULT 'OHB-PCMS',
  organization_name TEXT NOT NULL DEFAULT 'Oromia Health Bureau',
  tagline TEXT NOT NULL DEFAULT 'Polio Eradication & SIA Operations',
  footer_text TEXT NOT NULL DEFAULT 'Oromia Health Bureau · Polio Eradication & SIA Operations',
  contact_info TEXT DEFAULT '',
  copyright_text TEXT DEFAULT '© Oromia Health Bureau',
  login_welcome_heading TEXT NOT NULL DEFAULT 'Sign In to OHB-PCMS',
  login_subtitle TEXT NOT NULL DEFAULT 'Oromia Health Bureau · Polio Campaign Management System',
  login_description TEXT NOT NULL DEFAULT 'Real-time SIA vaccination monitoring, nOPV2/bOPV cold-chain accountability, AFP/AEFI surveillance, and security-affected settlement tracking.',
  login_footer_text TEXT NOT NULL DEFAULT 'Oromia Health Bureau · Polio Eradication & SIA Operations',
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
`;

const POSTGRES_SCHEMA_SQL = SQLITE_SCHEMA_SQL
  .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'BIGSERIAL PRIMARY KEY')
  .replace(/INTEGER REFERENCES/g, 'BIGINT REFERENCES')
  .replace(/INTEGER NOT NULL REFERENCES/g, 'BIGINT NOT NULL REFERENCES')
  .replace(/INTEGER UNIQUE REFERENCES/g, 'BIGINT UNIQUE REFERENCES')
  .replace(/INTEGER NOT NULL UNIQUE REFERENCES/g, 'BIGINT NOT NULL UNIQUE REFERENCES')
  .replace(/REAL/g, 'DOUBLE PRECISION')
  .replace(/DEFAULT \(datetime\('now'\)\)/g, 'DEFAULT NOW()');

export async function ensureSchema(db: DbClient): Promise<void> {
  const ddl = db.dialect === 'postgres' ? POSTGRES_SCHEMA_SQL : SQLITE_SCHEMA_SQL;
  await db.execRaw(ddl);

  // Non-destructive column migrations for existing databases
  if (db.dialect === 'postgres') {
    await db.execRaw(
      `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS campaign_year_id BIGINT REFERENCES campaign_years(id) ON DELETE RESTRICT;
       ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS round_label TEXT;`
    );
  } else {
    const cols = await db.query<{ name: string }>(`PRAGMA table_info(campaigns)`);
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('campaign_year_id')) {
      await db.execute(`ALTER TABLE campaigns ADD COLUMN campaign_year_id INTEGER REFERENCES campaign_years(id) ON DELETE RESTRICT`);
    }
    if (!colNames.has('round_label')) {
      await db.execute(`ALTER TABLE campaigns ADD COLUMN round_label TEXT`);
    }
  }
}
