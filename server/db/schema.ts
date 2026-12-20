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
  scope_level TEXT NOT NULL CHECK (scope_level IN ('NATIONAL','REGION','ZONE','WOREDA','SETTLEMENT','ADMINISTRATION')),
  structure_code TEXT NOT NULL DEFAULT 'ALL' CHECK (structure_code IN ('ALL','OLD_OROMIA','NEW_OROMIA')),
  region_id INTEGER REFERENCES regions(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES zones(id) ON DELETE CASCADE,
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE CASCADE,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE CASCADE,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE CASCADE,
  zone_town_city TEXT,
  administration TEXT,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE CASCADE,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE RESTRICT,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
  settlement_name_override TEXT,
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
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS zero_dose_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
  teams_deployed INTEGER NOT NULL DEFAULT 0 CHECK (teams_deployed >= 0),
  teams_expected_to_report INTEGER NOT NULL DEFAULT 0 CHECK (teams_expected_to_report >= 0),
  teams_reported INTEGER NOT NULL DEFAULT 0 CHECK (teams_reported >= 0),
  geographical_assignment_note TEXT,
  performance_notes TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS social_mobilization_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
  households_visited INTEGER NOT NULL DEFAULT 0 CHECK (households_visited >= 0),
  caregivers_group_discussions INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_group_discussions >= 0),
  caregivers_home_ipc INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_home_ipc >= 0),
  import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS report_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  submission_number INTEGER NOT NULL,
  submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  submitted_by_username TEXT,
  submitted_by_name TEXT,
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
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT,
  actor_name TEXT,
  actor_role_code TEXT NOT NULL,
  comments TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS report_correction_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  requested_by_username TEXT,
  requested_by_name TEXT,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
  woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL,
  settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
  administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
  structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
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
`;

const SCHEMA_INDEXES_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_targets_woreda
  ON campaign_targets (campaign_id, woreda_id) WHERE structure_code = 'OLD_OROMIA' AND settlement_id IS NULL AND woreda_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_targets_settlement
  ON campaign_targets (campaign_id, woreda_id, settlement_id) WHERE structure_code = 'OLD_OROMIA' AND settlement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_targets_new_unit
  ON campaign_targets (campaign_id, administrative_unit_id) WHERE structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_reports_woreda_day
  ON daily_reports (campaign_id, campaign_day_id, woreda_id) WHERE structure_code = 'OLD_OROMIA' AND settlement_id IS NULL AND woreda_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_reports_settlement_day
  ON daily_reports (campaign_id, campaign_day_id, settlement_id) WHERE structure_code = 'OLD_OROMIA' AND settlement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_reports_new_unit_day
  ON daily_reports (campaign_id, campaign_day_id, administrative_unit_id) WHERE structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_security_areas_old_settlement
  ON security_affected_areas (campaign_id, settlement_id) WHERE structure_code = 'OLD_OROMIA' AND settlement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_security_areas_new_unit
  ON security_affected_areas (campaign_id, administrative_unit_id, settlement_name_override) WHERE structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_vaccination_teams_old
  ON vaccination_teams (campaign_id, campaign_day_id, woreda_id) WHERE structure_code = 'OLD_OROMIA' AND woreda_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_vaccination_teams_new
  ON vaccination_teams (campaign_id, campaign_day_id, administrative_unit_id) WHERE structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_social_mobilization_old
  ON social_mobilization_records (campaign_id, campaign_day_id, woreda_id) WHERE structure_code = 'OLD_OROMIA' AND woreda_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_social_mobilization_new
  ON social_mobilization_records (campaign_id, campaign_day_id, administrative_unit_id) WHERE structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_daily_reports_campaign_day_status
  ON daily_reports (campaign_id, campaign_day_id, status);
CREATE INDEX IF NOT EXISTS ix_daily_reports_campaign_woreda_day
  ON daily_reports (campaign_id, woreda_id, campaign_day_id);
CREATE INDEX IF NOT EXISTS ix_daily_reports_structure
  ON daily_reports (campaign_id, structure_code, administrative_unit_id);
CREATE INDEX IF NOT EXISTS ix_campaign_targets_structure
  ON campaign_targets (campaign_id, structure_code, administrative_unit_id);
CREATE INDEX IF NOT EXISTS ix_campaign_targets_lookup
  ON campaign_targets (campaign_id, woreda_id, settlement_id);
CREATE INDEX IF NOT EXISTS ix_zero_dose_daily_report
  ON zero_dose_records (daily_report_id);
CREATE INDEX IF NOT EXISTS ix_under_vacc_daily_report
  ON under_vaccinated_records (daily_report_id);
CREATE INDEX IF NOT EXISTS ix_surveillance_daily_report
  ON surveillance_alerts (daily_report_id);
CREATE INDEX IF NOT EXISTS ix_vaccine_inv_daily_report
  ON vaccine_inventory (daily_report_id);
CREATE INDEX IF NOT EXISTS ix_report_approvals_report
  ON report_approvals (daily_report_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_report_corrections_report
  ON report_correction_requests (daily_report_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_user_geo_assignments_user
  ON user_geographical_assignments (user_id);
CREATE INDEX IF NOT EXISTS ix_user_sessions_user
  ON user_sessions (user_id);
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

const POSTGRES_SCHEMA_SQL = SQLITE_SCHEMA_SQL
  .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'BIGSERIAL PRIMARY KEY')
  .replace(/INTEGER REFERENCES/g, 'BIGINT REFERENCES')
  .replace(/INTEGER NOT NULL REFERENCES/g, 'BIGINT NOT NULL REFERENCES')
  .replace(/INTEGER UNIQUE REFERENCES/g, 'BIGINT UNIQUE REFERENCES')
  .replace(/INTEGER NOT NULL UNIQUE REFERENCES/g, 'BIGINT NOT NULL UNIQUE REFERENCES')
  .replace(/\bREAL\b/g, 'DOUBLE PRECISION')
  .replace(/DEFAULT \(datetime\('now'\)\)/g, 'DEFAULT NOW()');

export const CURRENT_SCHEMA_VERSION = 5;

const SCHEMA_MIGRATIONS_LIST: Array<{ version: string; name: string }> = [
  { version: '001_initial_pcms', name: 'Baseline OHB-PCMS core schema' },
  { version: '002_branding_visibility_sync', name: 'Branding, role settings visibility, campaign years/rounds & Excel sync' },
  { version: '003_invitations_backup_admin_structures', name: 'Automated user invitations, hardened backup/restore metadata & New/Old Oromia administrative structures' },
  { version: '004_structure_isolation_and_safe_user_delete', name: 'Strict Old vs New Oromia structure isolation across operational tables & safe user deletion history' },
  { version: '005_pg_ordered_migrations_and_report_indexes', name: 'Ordered table-before-alter-before-index migrations for PostgreSQL/SQLite & reports query indexes' },
];

const POSTGRES_ALTER_STATEMENTS: string[] = [
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS campaign_year_id BIGINT REFERENCES campaign_years(id) ON DELETE RESTRICT`,
  `ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS round_label TEXT`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS invitation_status TEXT NOT NULL DEFAULT 'ACTIVATED'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS activated_at TEXT`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS db_dialect TEXT NOT NULL DEFAULT 'postgres'`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 5`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS app_version TEXT NOT NULL DEFAULT '2.0.0'`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'VALIDATED'`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS last_validated_at TEXT`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS validation_summary_json TEXT NOT NULL DEFAULT '{}'`,
  `ALTER TABLE backup_records ADD COLUMN IF NOT EXISTS is_automatic INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE administrative_structures ADD COLUMN IF NOT EXISTS version TEXT NOT NULL DEFAULT '1.0'`,
  `ALTER TABLE administrative_structures ADD COLUMN IF NOT EXISTS source_checksum TEXT`,
  `ALTER TABLE administrative_structure_units ADD COLUMN IF NOT EXISTS old_zone_id BIGINT REFERENCES zones(id) ON DELETE SET NULL`,
  `ALTER TABLE administrative_structure_units ADD COLUMN IF NOT EXISTS old_woreda_id BIGINT REFERENCES woredas(id) ON DELETE SET NULL`,
  `ALTER TABLE administrative_unit_mappings ADD COLUMN IF NOT EXISTS old_woreda_id BIGINT REFERENCES woredas(id) ON DELETE SET NULL`,
  `ALTER TABLE email_delivery_logs ADD COLUMN IF NOT EXISTS dedup_key TEXT`,

  `ALTER TABLE user_geographical_assignments ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'ALL'`,
  `ALTER TABLE user_geographical_assignments ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE CASCADE`,
  `ALTER TABLE user_geographical_assignments ADD COLUMN IF NOT EXISTS zone_town_city TEXT`,
  `ALTER TABLE user_geographical_assignments ADD COLUMN IF NOT EXISTS administration TEXT`,

  `ALTER TABLE campaign_targets ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE campaign_targets ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE CASCADE`,
  `ALTER TABLE campaign_targets ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE import_batches ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE excel_sync_jobs ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,

  `ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE RESTRICT`,
  `ALTER TABLE daily_reports ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE vaccine_transactions ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE vaccine_transactions ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE vaccine_transactions ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE surveillance_alerts ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE surveillance_alerts ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE surveillance_alerts ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE security_affected_areas ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE security_affected_areas ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE security_affected_areas ADD COLUMN IF NOT EXISTS settlement_name_override TEXT`,
  `ALTER TABLE security_affected_areas ALTER COLUMN woreda_id DROP NOT NULL`,
  `ALTER TABLE security_affected_areas ALTER COLUMN settlement_id DROP NOT NULL`,

  `ALTER TABLE zero_dose_records ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE zero_dose_records ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE zero_dose_records ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE under_vaccinated_records ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE under_vaccinated_records ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE under_vaccinated_records ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE vaccination_teams ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE vaccination_teams ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE vaccination_teams ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE social_mobilization_records ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE social_mobilization_records ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,
  `ALTER TABLE social_mobilization_records ALTER COLUMN woreda_id DROP NOT NULL`,

  `ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'`,
  `ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS administrative_unit_id BIGINT REFERENCES administrative_structure_units(id) ON DELETE SET NULL`,

  `ALTER TABLE report_submissions ADD COLUMN IF NOT EXISTS submitted_by_username TEXT`,
  `ALTER TABLE report_submissions ADD COLUMN IF NOT EXISTS submitted_by_name TEXT`,
  `ALTER TABLE report_submissions ALTER COLUMN submitted_by DROP NOT NULL`,

  `ALTER TABLE report_approvals ADD COLUMN IF NOT EXISTS actor_username TEXT`,
  `ALTER TABLE report_approvals ADD COLUMN IF NOT EXISTS actor_name TEXT`,
  `ALTER TABLE report_approvals ALTER COLUMN actor_id DROP NOT NULL`,

  `ALTER TABLE report_correction_requests ADD COLUMN IF NOT EXISTS requested_by_username TEXT`,
  `ALTER TABLE report_correction_requests ADD COLUMN IF NOT EXISTS requested_by_name TEXT`,
  `ALTER TABLE report_correction_requests ALTER COLUMN requested_by DROP NOT NULL`,
];

const STALE_PG_PARTIAL_INDEXES = [
  'uq_campaign_targets_woreda',
  'uq_campaign_targets_settlement',
  'uq_daily_reports_woreda_day',
  'uq_daily_reports_settlement_day',
];

async function runPostgresSchemaMigrations(db: DbClient): Promise<void> {
  for (const stmt of POSTGRES_ALTER_STATEMENTS) {
    try {
      await db.execRaw(stmt);
    } catch (err) {
      const pgErr = err as { code?: string; routine?: string; message?: string };
      console.error(
        `[OHB-PCMS Schema] PostgreSQL migration failed (code=${pgErr.code || 'unknown'}, routine=${pgErr.routine || 'unknown'}): ${stmt} -> ${pgErr.message || String(err)}`
      );
      throw err;
    }
  }

  // Upgrade constraints safely without disturbing existing records
  await db.execRaw(`
    DO $$
    BEGIN
      ALTER TABLE user_geographical_assignments DROP CONSTRAINT IF EXISTS user_geographical_assignments_scope_level_check;
      ALTER TABLE user_geographical_assignments ADD CONSTRAINT user_geographical_assignments_scope_level_check
        CHECK (scope_level IN ('NATIONAL','REGION','ZONE','WOREDA','SETTLEMENT','ADMINISTRATION'));
      ALTER TABLE security_affected_areas DROP CONSTRAINT IF EXISTS security_affected_areas_campaign_id_settlement_id_key;
      ALTER TABLE vaccination_teams DROP CONSTRAINT IF EXISTS vaccination_teams_campaign_id_campaign_day_id_woreda_id_key;
      ALTER TABLE social_mobilization_records DROP CONSTRAINT IF EXISTS social_mobilization_records_campaign_id_campaign_day_id_woreda_id_key;
      ALTER TABLE report_submissions DROP CONSTRAINT IF EXISTS report_submissions_submitted_by_fkey;
      ALTER TABLE report_submissions ADD CONSTRAINT report_submissions_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE report_approvals DROP CONSTRAINT IF EXISTS report_approvals_actor_id_fkey;
      ALTER TABLE report_approvals ADD CONSTRAINT report_approvals_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE report_correction_requests DROP CONSTRAINT IF EXISTS report_correction_requests_requested_by_fkey;
      ALTER TABLE report_correction_requests ADD CONSTRAINT report_correction_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL;
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'OHB-PCMS constraint upgrade skipped: % (%)', SQLERRM, SQLSTATE;
    END $$;
  `);

  // Drop obsolete pre-v4 partial unique indexes lacking structure_code so Step 3 recreates them cleanly
  for (const idxName of STALE_PG_PARTIAL_INDEXES) {
    const existing = await db.queryOne<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1`,
      [idxName]
    );
    if (existing && !existing.indexdef.includes('structure_code')) {
      await db.execRaw(`DROP INDEX IF EXISTS ${idxName}`);
    }
  }
}

export async function ensureSchema(db: DbClient): Promise<void> {
  // Step 1: On SQLite, upgrade legacy tables before creating tables/indexes
  if (db.dialect === 'sqlite') {
    const tableCheck = await db.queryOne<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`
    );
    const hasMig004 = tableCheck
      ? await db.queryOne<{ version: string }>(
          `SELECT version FROM schema_migrations WHERE version = $1`,
          ['004_structure_isolation_and_safe_user_delete']
        )
      : null;

    let needsMig004 = !hasMig004;
    if (!needsMig004) {
      const checks: Array<[string, string[]]> = [
        ['user_geographical_assignments', ['structure_code', 'administrative_unit_id', 'zone_town_city', 'administration']],
        ['campaign_targets', ['structure_code', 'administrative_unit_id']],
        ['import_batches', ['structure_code']],
        ['excel_sync_jobs', ['structure_code']],
        ['daily_reports', ['structure_code', 'administrative_unit_id']],
        ['vaccine_transactions', ['structure_code', 'administrative_unit_id']],
        ['surveillance_alerts', ['structure_code', 'administrative_unit_id']],
        ['security_affected_areas', ['structure_code', 'administrative_unit_id', 'settlement_name_override']],
        ['zero_dose_records', ['structure_code', 'administrative_unit_id']],
        ['under_vaccinated_records', ['structure_code', 'administrative_unit_id']],
        ['vaccination_teams', ['structure_code', 'administrative_unit_id']],
        ['social_mobilization_records', ['structure_code', 'administrative_unit_id']],
        ['operational_alerts', ['structure_code', 'administrative_unit_id']],
        ['report_submissions', ['submitted_by_username', 'submitted_by_name']],
        ['report_approvals', ['actor_username', 'actor_name']],
        ['report_correction_requests', ['requested_by_username', 'requested_by_name']],
      ];
      for (const [tbl, requiredCols] of checks) {
        const cols = await db.query<{ name: string }>(`PRAGMA table_info(${tbl})`);
        if (cols.length > 0 && requiredCols.some((reqCol) => !cols.some((c) => c.name === reqCol))) {
          needsMig004 = true;
          break;
        }
      }
    }

    if (needsMig004) {
      await runSqliteMigration004(db);
    }
  }

  // Step 2: Create all missing tables ONLY (no indexes yet, preventing PG 42703 on pre-existing tables)
  const tablesDdl = db.dialect === 'postgres' ? POSTGRES_SCHEMA_SQL : SQLITE_SCHEMA_SQL;
  await db.execRaw(tablesDdl);

  // Step 3: Apply all idempotent column & constraint migrations BEFORE creating any indexes
  if (db.dialect === 'postgres') {
    await runPostgresSchemaMigrations(db);
  } else {
    const ensureSqliteCol = async (table: string, col: string, ddlDef: string) => {
      const cols = await db.query<{ name: string }>(`PRAGMA table_info(${table})`);
      if (cols.length > 0 && !cols.some((c) => c.name === col)) {
        await db.execute(`ALTER TABLE ${table} ADD COLUMN ${ddlDef}`);
      }
    };
    await ensureSqliteCol('campaigns', 'campaign_year_id', 'campaign_year_id INTEGER REFERENCES campaign_years(id) ON DELETE RESTRICT');
    await ensureSqliteCol('campaigns', 'round_label', 'round_label TEXT');
    await ensureSqliteCol('users', 'invitation_status', "invitation_status TEXT NOT NULL DEFAULT 'ACTIVATED'");
    await ensureSqliteCol('users', 'activated_at', 'activated_at TEXT');
    await ensureSqliteCol('backup_records', 'db_dialect', "db_dialect TEXT NOT NULL DEFAULT 'sqlite'");
    await ensureSqliteCol('backup_records', 'schema_version', 'schema_version INTEGER NOT NULL DEFAULT 5');
    await ensureSqliteCol('backup_records', 'app_version', "app_version TEXT NOT NULL DEFAULT '2.0.0'");
    await ensureSqliteCol('backup_records', 'validation_status', "validation_status TEXT NOT NULL DEFAULT 'VALIDATED'");
    await ensureSqliteCol('backup_records', 'last_validated_at', 'last_validated_at TEXT');
    await ensureSqliteCol('backup_records', 'validation_summary_json', "validation_summary_json TEXT NOT NULL DEFAULT '{}'");
    await ensureSqliteCol('backup_records', 'is_automatic', 'is_automatic INTEGER NOT NULL DEFAULT 0');
    await ensureSqliteCol('administrative_structures', 'version', "version TEXT NOT NULL DEFAULT '1.0'");
    await ensureSqliteCol('administrative_structures', 'source_checksum', 'source_checksum TEXT');
    await ensureSqliteCol('administrative_structure_units', 'old_zone_id', 'old_zone_id INTEGER REFERENCES zones(id) ON DELETE SET NULL');
    await ensureSqliteCol('administrative_structure_units', 'old_woreda_id', 'old_woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL');
    await ensureSqliteCol('administrative_unit_mappings', 'old_woreda_id', 'old_woreda_id INTEGER REFERENCES woredas(id) ON DELETE SET NULL');
    await ensureSqliteCol('email_delivery_logs', 'dedup_key', 'dedup_key TEXT');
  }

  // Step 4: Create all indexes (now guaranteed that every referenced column exists)
  if (db.dialect === 'postgres') {
    const idxStatements = SCHEMA_INDEXES_SQL
      .split(';')
      .map((stmt) => stmt.trim())
      .filter(Boolean);
    for (const stmt of idxStatements) {
      try {
        await db.execRaw(stmt);
      } catch (err) {
        const pgErr = err as { code?: string; routine?: string; message?: string };
        console.error(
          `[OHB-PCMS Schema] PostgreSQL index creation failed (code=${pgErr.code || 'unknown'}, routine=${pgErr.routine || 'unknown'}): ${stmt} -> ${pgErr.message || String(err)}`
        );
        throw err;
      }
    }
  } else {
    await db.execRaw(SCHEMA_INDEXES_SQL);
  }

  // Step 5: Record applied migrations idempotently
  for (const mig of SCHEMA_MIGRATIONS_LIST) {
    if (db.dialect === 'postgres') {
      await db.execute(
        `INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
        [mig.version, mig.name]
      );
    } else {
      await db.execute(
        `INSERT OR IGNORE INTO schema_migrations (version, name) VALUES ($1, $2)`,
        [mig.version, mig.name]
      );
    }
  }
}

async function runSqliteMigration004(db: DbClient): Promise<void> {
  const ensureCol = async (table: string, col: string, ddlDef: string) => {
    const cols = await db.query<{ name: string }>(`PRAGMA table_info(${table})`);
    if (cols.length > 0 && !cols.some((c) => c.name === col)) {
      await db.execute(`ALTER TABLE ${table} ADD COLUMN ${ddlDef}`);
    }
  };

  // Simple column additions on tables without inline unique/FK changes
  await ensureCol('import_batches', 'structure_code', "structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'");
  await ensureCol('excel_sync_jobs', 'structure_code', "structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'");
  await ensureCol('operational_alerts', 'structure_code', "structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA'");
  await ensureCol('operational_alerts', 'administrative_unit_id', 'administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL');

  // Drop old partial unique indexes so ensureSchema recreates structure-scoped ones
  await db.execRaw(`
    DROP INDEX IF EXISTS uq_campaign_targets_woreda;
    DROP INDEX IF EXISTS uq_campaign_targets_settlement;
    DROP INDEX IF EXISTS uq_daily_reports_woreda_day;
    DROP INDEX IF EXISTS uq_daily_reports_settlement_day;
  `);

  // Must disable foreign keys OUTSIDE a transaction in SQLite before rebuilding tables
  await db.execRaw(`PRAGMA foreign_keys = OFF;`);
  try {
    await db.transaction(async (tx) => {
      const rebuildIfNeeded = async (
        table: string,
        needsRebuild: () => Promise<boolean>,
        tempCreateSql: string,
        copySql: string,
        postSql = ''
      ) => {
        const exists = await tx.queryOne<{ name: string }>(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name = $1`,
          [table]
        );
        if (!exists) return;
        if (!(await needsRebuild())) return;

        await tx.execRaw(`DROP TABLE IF EXISTS ${table}__mig004;`);
        await tx.execRaw(tempCreateSql);
        await tx.execRaw(copySql);
        await tx.execRaw(`DROP TABLE ${table};`);
        await tx.execRaw(`ALTER TABLE ${table}__mig004 RENAME TO ${table};`);
        if (postSql) {
          await tx.execRaw(postSql);
        }
      };

      const hasCol = async (table: string, col: string) => {
        const cols = await tx.query<{ name: string; notnull: number }>(`PRAGMA table_info(${table})`);
        return cols.find((c) => c.name === col);
      };

      await rebuildIfNeeded(
        'user_geographical_assignments',
        async () => !(await hasCol('user_geographical_assignments', 'structure_code')),
        `CREATE TABLE user_geographical_assignments__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          scope_level TEXT NOT NULL CHECK (scope_level IN ('NATIONAL','REGION','ZONE','WOREDA','SETTLEMENT','ADMINISTRATION')),
          structure_code TEXT NOT NULL DEFAULT 'ALL' CHECK (structure_code IN ('ALL','OLD_OROMIA','NEW_OROMIA')),
          region_id INTEGER REFERENCES regions(id) ON DELETE CASCADE,
          zone_id INTEGER REFERENCES zones(id) ON DELETE CASCADE,
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE CASCADE,
          settlement_id INTEGER REFERENCES settlements(id) ON DELETE CASCADE,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE CASCADE,
          zone_town_city TEXT,
          administration TEXT,
          is_primary INTEGER NOT NULL DEFAULT 1,
          assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO user_geographical_assignments__mig004 (
          id, user_id, scope_level, structure_code, region_id, zone_id, woreda_id, settlement_id, is_primary, assigned_by, created_at
        )
        SELECT id, user_id, scope_level,
          CASE WHEN scope_level IN ('ZONE','WOREDA','SETTLEMENT') THEN 'OLD_OROMIA' ELSE 'ALL' END,
          region_id, zone_id, woreda_id, settlement_id, is_primary, assigned_by, created_at
        FROM user_geographical_assignments;`
      );

      await rebuildIfNeeded(
        'campaign_targets',
        async () => {
          const wCol = await hasCol('campaign_targets', 'woreda_id');
          const sCol = await hasCol('campaign_targets', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE campaign_targets__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE CASCADE,
          total_planned_target INTEGER NOT NULL DEFAULT 0 CHECK (total_planned_target >= 0),
          target_0_11m INTEGER,
          target_12_59m INTEGER,
          target_60_120m INTEGER,
          daily_target_override REAL,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO campaign_targets__mig004 (
          id, campaign_id, structure_code, woreda_id, settlement_id, total_planned_target,
          target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
        )
        SELECT id, campaign_id, 'OLD_OROMIA', woreda_id, settlement_id, total_planned_target,
          target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
        FROM campaign_targets;`
      );

      await rebuildIfNeeded(
        'daily_reports',
        async () => {
          const wCol = await hasCol('daily_reports', 'woreda_id');
          const sCol = await hasCol('daily_reports', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE daily_reports__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE RESTRICT,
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
        );`,
        `INSERT INTO daily_reports__mig004 (
          id, campaign_id, campaign_day_id, structure_code, woreda_id, settlement_id, report_scope,
          status, version_number, is_locked, rejection_reason, remarks, import_batch_id,
          created_by, submitted_by, submitted_at, reviewed_by, reviewed_at, approved_by, approved_at, created_at, updated_at
        )
        SELECT id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id, settlement_id, report_scope,
          status, version_number, is_locked, rejection_reason, remarks, import_batch_id,
          created_by, submitted_by, submitted_at, reviewed_by, reviewed_at, approved_by, approved_at, created_at, updated_at
        FROM daily_reports;`
      );

      await rebuildIfNeeded(
        'vaccine_transactions',
        async () => {
          const wCol = await hasCol('vaccine_transactions', 'woreda_id');
          const sCol = await hasCol('vaccine_transactions', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE vaccine_transactions__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
        );`,
        `INSERT INTO vaccine_transactions__mig004 (
          id, campaign_id, campaign_day_id, structure_code, woreda_id, vaccine_type, txn_type,
          vials_delta, batch_number, expiry_date, vvm_stage, reference_note, recorded_by, import_batch_id, created_at
        )
        SELECT id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id, vaccine_type, txn_type,
          vials_delta, batch_number, expiry_date, vvm_stage, reference_note, recorded_by, import_batch_id, created_at
        FROM vaccine_transactions;`
      );

      await rebuildIfNeeded(
        'surveillance_alerts',
        async () => {
          const wCol = await hasCol('surveillance_alerts', 'woreda_id');
          const sCol = await hasCol('surveillance_alerts', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE surveillance_alerts__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
        );`,
        `INSERT INTO surveillance_alerts__mig004 (
          id, daily_report_id, campaign_id, campaign_day_id, structure_code, woreda_id, settlement_id,
          alert_type, alert_count, reporting_date, status, follow_up_notes, responsible_officer_id,
          responsible_officer_name, sensitive_case_details_json, remarks, created_by, import_batch_id, created_at, updated_at
        )
        SELECT id, daily_report_id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id, settlement_id,
          alert_type, alert_count, reporting_date, status, follow_up_notes, responsible_officer_id,
          responsible_officer_name, sensitive_case_details_json, remarks, created_by, import_batch_id, created_at, updated_at
        FROM surveillance_alerts;`
      );

      await rebuildIfNeeded(
        'security_affected_areas',
        async () => {
          const wCol = await hasCol('security_affected_areas', 'woreda_id');
          const sCol = await hasCol('security_affected_areas', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE security_affected_areas__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          settlement_id INTEGER REFERENCES settlements(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
          settlement_name_override TEXT,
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
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO security_affected_areas__mig004 (
          id, campaign_id, structure_code, woreda_id, settlement_id, source_sn, security_classification,
          accessibility_status, unreached_population, sub_zone_note, last_status_update, operational_remarks,
          responsible_officer_id, responsible_officer_name, import_batch_id, created_at, updated_at
        )
        SELECT id, campaign_id, 'OLD_OROMIA', woreda_id, settlement_id, source_sn, security_classification,
          accessibility_status, unreached_population, sub_zone_note, last_status_update, operational_remarks,
          responsible_officer_id, responsible_officer_name, import_batch_id, created_at, updated_at
        FROM security_affected_areas;`
      );

      for (const tbl of ['zero_dose_records', 'under_vaccinated_records'] as const) {
        await rebuildIfNeeded(
          tbl,
          async () => {
            const wCol = await hasCol(tbl, 'woreda_id');
            const sCol = await hasCol(tbl, 'structure_code');
            return !sCol || Boolean(wCol?.notnull);
          },
          `CREATE TABLE ${tbl}__mig004 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            daily_report_id INTEGER REFERENCES daily_reports(id) ON DELETE CASCADE,
            campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
            campaign_day_id INTEGER REFERENCES campaign_days(id) ON DELETE RESTRICT,
            structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
            woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
            settlement_id INTEGER REFERENCES settlements(id) ON DELETE SET NULL,
            administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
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
          );`,
          `INSERT INTO ${tbl}__mig004 (
            id, daily_report_id, campaign_id, campaign_day_id, structure_code, woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, unique_child_code, dedup_verified,
            follow_up_notes, recorded_by, import_batch_id, created_at, updated_at
          )
          SELECT id, daily_report_id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, unique_child_code, dedup_verified,
            follow_up_notes, recorded_by, import_batch_id, created_at, updated_at
          FROM ${tbl};`
        );
      }

      await rebuildIfNeeded(
        'vaccination_teams',
        async () => {
          const wCol = await hasCol('vaccination_teams', 'woreda_id');
          const sCol = await hasCol('vaccination_teams', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE vaccination_teams__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
          teams_deployed INTEGER NOT NULL DEFAULT 0 CHECK (teams_deployed >= 0),
          teams_expected_to_report INTEGER NOT NULL DEFAULT 0 CHECK (teams_expected_to_report >= 0),
          teams_reported INTEGER NOT NULL DEFAULT 0 CHECK (teams_reported >= 0),
          geographical_assignment_note TEXT,
          performance_notes TEXT,
          import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO vaccination_teams__mig004 (
          id, daily_report_id, campaign_id, campaign_day_id, structure_code, woreda_id,
          teams_deployed, teams_expected_to_report, teams_reported, geographical_assignment_note,
          performance_notes, import_batch_id, updated_at
        )
        SELECT id, daily_report_id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id,
          teams_deployed, teams_expected_to_report, teams_reported, geographical_assignment_note,
          performance_notes, import_batch_id, updated_at
        FROM vaccination_teams;`
      );

      await rebuildIfNeeded(
        'social_mobilization_records',
        async () => {
          const wCol = await hasCol('social_mobilization_records', 'woreda_id');
          const sCol = await hasCol('social_mobilization_records', 'structure_code');
          return !sCol || Boolean(wCol?.notnull);
        },
        `CREATE TABLE social_mobilization_records__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER UNIQUE REFERENCES daily_reports(id) ON DELETE CASCADE,
          campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
          campaign_day_id INTEGER NOT NULL REFERENCES campaign_days(id) ON DELETE RESTRICT,
          structure_code TEXT NOT NULL DEFAULT 'OLD_OROMIA' CHECK (structure_code IN ('OLD_OROMIA','NEW_OROMIA')),
          woreda_id INTEGER REFERENCES woredas(id) ON DELETE RESTRICT,
          administrative_unit_id INTEGER REFERENCES administrative_structure_units(id) ON DELETE SET NULL,
          households_visited INTEGER NOT NULL DEFAULT 0 CHECK (households_visited >= 0),
          caregivers_group_discussions INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_group_discussions >= 0),
          caregivers_home_ipc INTEGER NOT NULL DEFAULT 0 CHECK (caregivers_home_ipc >= 0),
          import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO social_mobilization_records__mig004 (
          id, daily_report_id, campaign_id, campaign_day_id, structure_code, woreda_id,
          households_visited, caregivers_group_discussions, caregivers_home_ipc, import_batch_id, updated_at
        )
        SELECT id, daily_report_id, campaign_id, campaign_day_id, 'OLD_OROMIA', woreda_id,
          households_visited, caregivers_group_discussions, caregivers_home_ipc, import_batch_id, updated_at
        FROM social_mobilization_records;`
      );

      await rebuildIfNeeded(
        'report_submissions',
        async () => {
          const sb = await hasCol('report_submissions', 'submitted_by');
          const sn = await hasCol('report_submissions', 'submitted_by_username');
          return !sn || Boolean(sb?.notnull);
        },
        `CREATE TABLE report_submissions__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
          submission_number INTEGER NOT NULL,
          submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          submitted_by_username TEXT,
          submitted_by_name TEXT,
          submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
          snapshot_payload_json TEXT NOT NULL,
          submission_note TEXT,
          UNIQUE (daily_report_id, submission_number)
        );`,
        `INSERT INTO report_submissions__mig004 (
          id, daily_report_id, submission_number, submitted_by, submitted_by_username, submitted_by_name,
          submitted_at, snapshot_payload_json, submission_note
        )
        SELECT rs.id, rs.daily_report_id, rs.submission_number, rs.submitted_by,
          u.username, u.full_name, rs.submitted_at, rs.snapshot_payload_json, rs.submission_note
        FROM report_submissions rs
        LEFT JOIN users u ON u.id = rs.submitted_by;`
      );

      await rebuildIfNeeded(
        'report_approvals',
        async () => {
          const ac = await hasCol('report_approvals', 'actor_id');
          const an = await hasCol('report_approvals', 'actor_username');
          return !an || Boolean(ac?.notnull);
        },
        `CREATE TABLE report_approvals__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
          submission_id INTEGER NOT NULL REFERENCES report_submissions(id) ON DELETE RESTRICT,
          action TEXT NOT NULL CHECK (action IN ('SUBMITTED','REVIEW_STARTED','APPROVED','RETURNED','CORRECTION_REQUESTED','CORRECTION_APPROVED','CORRECTION_REJECTED')),
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          actor_username TEXT,
          actor_name TEXT,
          actor_role_code TEXT NOT NULL,
          comments TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO report_approvals__mig004 (
          id, daily_report_id, submission_id, action, actor_id, actor_username, actor_name,
          actor_role_code, comments, created_at
        )
        SELECT ra.id, ra.daily_report_id, ra.submission_id, ra.action, ra.actor_id,
          u.username, u.full_name, ra.actor_role_code, ra.comments, ra.created_at
        FROM report_approvals ra
        LEFT JOIN users u ON u.id = ra.actor_id;`
      );

      await rebuildIfNeeded(
        'report_correction_requests',
        async () => {
          const rb = await hasCol('report_correction_requests', 'requested_by');
          const rn = await hasCol('report_correction_requests', 'requested_by_username');
          return !rn || Boolean(rb?.notnull);
        },
        `CREATE TABLE report_correction_requests__mig004 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          daily_report_id INTEGER NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
          requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          requested_by_username TEXT,
          requested_by_name TEXT,
          reason TEXT NOT NULL,
          proposed_changes_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reviewed_at TEXT,
          review_comment TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );`,
        `INSERT INTO report_correction_requests__mig004 (
          id, daily_report_id, requested_by, requested_by_username, requested_by_name,
          reason, proposed_changes_json, status, reviewed_by, reviewed_at, review_comment, created_at
        )
        SELECT rcr.id, rcr.daily_report_id, rcr.requested_by, u.username, u.full_name,
          rcr.reason, rcr.proposed_changes_json, rcr.status, rcr.reviewed_by, rcr.reviewed_at, rcr.review_comment, rcr.created_at
        FROM report_correction_requests rcr
        LEFT JOIN users u ON u.id = rcr.requested_by;`
      );
    });
  } finally {
    await db.execRaw(`PRAGMA foreign_keys = ON;`);
  }
}
