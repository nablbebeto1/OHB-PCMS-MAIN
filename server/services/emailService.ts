import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { DbClient } from '../db/client.ts';
import { decryptSecret, encryptSecret } from '../utils/security.ts';

export type SmtpEncryption = 'NONE' | 'SSL_TLS' | 'STARTTLS';
export type EmailDeliveryStatus = 'QUEUED' | 'SENT' | 'DELIVERY_CONFIRMED' | 'FAILED';

export type NotificationEventKey =
  | 'USER_INVITATION'
  | 'NEW_USER_CREATED'
  | 'PASSWORD_RESET_REQUEST'
  | 'ADMIN_PASSWORD_RESET'
  | 'CAMPAIGN_YEAR_ACTIVATION'
  | 'CAMPAIGN_ROUND_ACTIVATION'
  | 'NEW_CAMPAIGN_DATA_UPLOAD'
  | 'DATA_UPLOAD_FAILURE'
  | 'IMPORTANT_SYSTEM_ALERT'
  | 'REPORTING_DEADLINE_REMINDER'
  | 'SYSTEM_MAINTENANCE';

export interface NotificationEventSeed {
  eventKey: NotificationEventKey;
  eventName: string;
  description: string;
  recipientScope: 'TARGET_USER' | 'ADMINS' | 'COORDINATORS' | 'ALL_ACTIVE_USERS';
  defaultEnabled: boolean;
  subjectTemplate: string;
  bodyTemplate: string;
}

export const DEFAULT_SENDER_NAME = 'Oromia Health Bureau – OHB-PCMS';

export const EMAIL_NOTIFICATION_EVENTS: NotificationEventSeed[] = [
  {
    eventKey: 'USER_INVITATION',
    eventName: 'User Account Invitation & Activation',
    description: 'Sent when an authorized administrator invites a new user to activate their OHB-PCMS account and create their own password.',
    recipientScope: 'TARGET_USER',
    defaultEnabled: true,
    subjectTemplate: 'Welcome to OHB-PCMS – Complete Your Account Setup',
    bodyTemplate:
      'Dear {{user_name}},\n\nYou have been invited to join the Oromia Health Bureau Polio Campaign Management System (OHB-PCMS).\n\nAssigned Role: {{role_name}}\nUsername: {{username}}\nGeographical Assignment: {{geo_scope}}\nInvitation Expires: {{expires_at}} ({{expiration_hours}} hours)\n\nActivate your account and set your personal password using the single-use link below:\n{{activation_link}}\n\nFor security, no password was generated or sent in this message. If you did not expect this invitation, please contact your OHB administrator.',
  },
  {
    eventKey: 'NEW_USER_CREATED',
    eventName: 'New User Account Creation',
    description: 'Sent to newly provisioned OHB-PCMS officers with account confirmation and sign-in details.',
    recipientScope: 'TARGET_USER',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Account Created for {{user_name}}',
    bodyTemplate:
      'Dear {{user_name}},\n\nYour OHB-PCMS account ({{username}}) has been created for {{campaign_year}} ({{campaign_round}}) polio campaign operations.\n\nPlease sign in via the official OHB-PCMS portal on {{submission_date}} and change your initial password upon first login.',
  },
  {
    eventKey: 'PASSWORD_RESET_REQUEST',
    eventName: 'Password Reset Requests',
    description: 'Sent when a user requests a password reset link through the sign-in portal.',
    recipientScope: 'TARGET_USER',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Password Reset Request',
    bodyTemplate:
      'Dear {{user_name}},\n\nA password reset was requested for your {{system_name}} account on {{submission_date}}.\n\nUse the secure reset link or token below within 1 hour:\n{{reset_link}}\n\nIf you did not request this change, contact your OHB Super Administrator immediately.',
  },
  {
    eventKey: 'ADMIN_PASSWORD_RESET',
    eventName: 'Administrator-Issued Password Reset Notifications',
    description: 'Sent to a user when an administrator issues a password reset token.',
    recipientScope: 'TARGET_USER',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Administrator Password Reset Issued',
    bodyTemplate:
      'Dear {{user_name}},\n\nAn OHB-PCMS administrator issued a password reset for your account on {{submission_date}}.\n\nComplete your password update using the secure link or administrator-issued token:\n{{reset_link}}\n\nThis reset credential expires in 24 hours.',
  },
  {
    eventKey: 'CAMPAIGN_YEAR_ACTIVATION',
    eventName: 'Campaign Year Activation',
    description: 'Notifies campaign users when an annual polio SIA campaign year is activated or set as default.',
    recipientScope: 'COORDINATORS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Campaign Year {{campaign_year}} Activated',
    bodyTemplate:
      'Dear {{user_name}},\n\nCampaign Year {{campaign_year}} has been activated in {{system_name}} on {{submission_date}}.\n\nAll dashboards, reporting workflows, and analytics are ready for {{campaign_year}} ({{campaign_round}}) operations.',
  },
  {
    eventKey: 'CAMPAIGN_ROUND_ACTIVATION',
    eventName: 'Campaign Round Activation',
    description: 'Notifies operational staff when Round 1 or Round 2 of a campaign year is activated.',
    recipientScope: 'COORDINATORS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] {{campaign_year}} {{campaign_round}} Activated',
    bodyTemplate:
      'Dear {{user_name}},\n\n{{campaign_round}} of Campaign Year {{campaign_year}} is now ACTIVE as of {{submission_date}}.\n\nAssigned Woreda and Zone officers may begin submitting daily administrative reports, vaccine stock ledgers, and surveillance updates.',
  },
  {
    eventKey: 'NEW_CAMPAIGN_DATA_UPLOAD',
    eventName: 'New Campaign Data Uploads',
    description: 'Confirms when a campaign workbook import batch is validated and committed.',
    recipientScope: 'ADMINS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Campaign Data Uploaded ({{campaign_year}} · {{campaign_round}})',
    bodyTemplate:
      'Dear {{user_name}},\n\nA campaign data upload ({{file_name}}) was successfully imported into {{system_name}} for {{campaign_year}} {{campaign_round}} on {{submission_date}}.\n\nImported rows: {{imported_count}}.',
  },
  {
    eventKey: 'DATA_UPLOAD_FAILURE',
    eventName: 'Data Upload or Processing Failures',
    description: 'Alerts administrators and the uploader when a workbook upload or validation fails.',
    recipientScope: 'ADMINS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Data Upload Failure Alert ({{campaign_year}})',
    bodyTemplate:
      'Dear {{user_name}},\n\nA data upload or validation failure occurred in {{system_name}} on {{submission_date}} for {{campaign_year}} {{campaign_round}}.\n\nFile: {{file_name}}\nDetails: {{error_summary}}\n\nPlease review the workbook formatting and re-submit.',
  },
  {
    eventKey: 'IMPORTANT_SYSTEM_ALERT',
    eventName: 'Important System Alerts',
    description: 'Broadcasts critical early-warning alerts, AFP surveillance triggers, and cold-chain discrepancies.',
    recipientScope: 'ADMINS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Important Alert: {{alert_title}}',
    bodyTemplate:
      'Dear {{user_name}},\n\nAn important system alert ({{alert_severity}}) was detected in {{system_name}} on {{submission_date}} for {{campaign_year}} {{campaign_round}}:\n\n{{alert_title}}\n{{error_summary}}\n\nSign in to the Early Warning Alerts center to review and acknowledge.',
  },
  {
    eventKey: 'REPORTING_DEADLINE_REMINDER',
    eventName: 'Reporting Deadline Reminders',
    description: 'Reminds coordinators and officers of pending or overdue daily campaign reports.',
    recipientScope: 'COORDINATORS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Reporting Deadline Reminder ({{campaign_year}} · {{campaign_round}})',
    bodyTemplate:
      'Dear {{user_name}},\n\nThis is a reminder to finalize and submit all pending daily campaign reports for {{campaign_year}} {{campaign_round}} as of {{submission_date}}.\n\nSummary: {{error_summary}}',
  },
  {
    eventKey: 'SYSTEM_MAINTENANCE',
    eventName: 'System Maintenance Notifications',
    description: 'Informs active users of scheduled OHB-PCMS maintenance windows or platform updates.',
    recipientScope: 'ALL_ACTIVE_USERS',
    defaultEnabled: true,
    subjectTemplate: '[{{system_name}}] Scheduled System Maintenance Notice',
    bodyTemplate:
      'Dear {{user_name}},\n\nPlease note the upcoming {{system_name}} maintenance window communicated on {{submission_date}}:\n\n{{maintenance_window}}\n\nAll campaign data remains safely preserved. Contact your administrator if urgent access is required.',
  },
];

export interface PublicSmtpConfig {
  id: number | null;
  smtpHost: string;
  smtpPort: number;
  encryption: SmtpEncryption;
  smtpUsername: string;
  hasPassword: boolean;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  connectionTimeoutSec: number;
  validateCertificates: boolean;
  isEnabled: boolean;
  source?: 'DATABASE' | 'ENVIRONMENT' | 'NONE';
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestMessage: string | null;
  updatedAt: string | null;
}

export interface SmtpConfigInput {
  smtpHost: string;
  smtpPort: number;
  encryption: SmtpEncryption;
  smtpUsername?: string;
  smtpPassword?: string;
  clearPassword?: boolean;
  senderName: string;
  senderEmail: string;
  replyToEmail?: string;
  connectionTimeoutSec: number;
  validateCertificates?: boolean;
  isEnabled: boolean;
}

interface SmtpRow {
  id: number;
  smtp_host: string;
  smtp_port: number;
  encryption: SmtpEncryption;
  smtp_username: string | null;
  smtp_password_encrypted: string | null;
  sender_name: string;
  sender_email: string;
  reply_to_email: string | null;
  connection_timeout_sec: number;
  validate_certificates: number;
  is_enabled: number;
  last_tested_at: string | null;
  last_test_status: string | null;
  last_test_message: string | null;
  updated_at: string | null;
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:\s@"]+@[^\s@<>()[\]\\,;:\s@"]+\.[^\s@<>()[\]\\,;:\s@"]+$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

export function isValidEmail(email: string): boolean {
  const clean = email.trim();
  if (!clean || /[\r\n]/.test(clean) || clean.length > 254) return false;
  return EMAIL_RE.test(clean);
}

export function isValidSmtpHost(host: string): boolean {
  const clean = host.trim();
  if (!clean || /[\r\n\s]/.test(clean)) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) return true;
  return HOST_RE.test(clean);
}

export function sanitizeHeaderText(val: string): string {
  return val.replace(/[\r\n]+/g, ' ').trim();
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeSafeLink(url: string): string {
  const clean = url.trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  return clean.replace(/javascript:/gi, '').replace(/data:/gi, '');
}

export function sanitizeSmtpErrorMessage(err: unknown, secretsToRedact: string[] = []): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown SMTP error');
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const responseCode =
    typeof err === 'object' && err && 'responseCode' in err ? Number((err as { responseCode?: unknown }).responseCode || 0) : 0;

  let friendly = raw;
  if (code === 'EAUTH' || responseCode === 535 || /535\b|authentication failed|invalid credentials/i.test(raw)) {
    friendly = 'SMTP authentication failed (535): please verify the SMTP username and password.';
  } else if (code === 'ECONNREFUSED') {
    friendly = 'Connection refused by the mail server. Verify SMTP host, port, and firewall access.';
  } else if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timeout/i.test(raw)) {
    friendly = 'SMTP connection timed out. Check host reachability, port, or increase the connection timeout.';
  } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    friendly = 'Mail server hostname could not be resolved via DNS.';
  } else if (/CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|TLS|SSL/i.test(raw)) {
    friendly = `TLS/SSL verification error: ${raw}`;
  } else if (responseCode >= 550 && responseCode < 560) {
    friendly = `Mail server rejected recipient or sender (${responseCode}). Verify sender and recipient addresses.`;
  }

  // Strip base64 AUTH tokens, bearer tokens, or known secret strings
  friendly = friendly
    .replace(/AUTH\s+(?:PLAIN|LOGIN)\s+[A-Za-z0-9+/=]+/gi, 'AUTH [REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/resetToken=[A-Za-z0-9_-]+/gi, 'resetToken=[REDACTED]');

  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 3) {
      friendly = friendly.split(secret).join('[REDACTED]');
    }
  }
  return friendly.slice(0, 500);
}

function isTransientSmtpError(err: unknown): boolean {
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const responseCode =
    typeof err === 'object' && err && 'responseCode' in err ? Number((err as { responseCode?: unknown }).responseCode || 0) : 0;
  if (['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ESOCKET', 'EPIPE'].includes(code)) return true;
  if (responseCode >= 400 && responseCode < 500) return true;
  return false;
}

export async function seedEmailSettingsAndTemplates(db: DbClient): Promise<void> {
  const now = new Date().toISOString();
  for (const item of EMAIL_NOTIFICATION_EVENTS) {
    const existingSetting = await db.queryOne<{ event_key: string }>(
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

    const existingTpl = await db.queryOne<{ event_key: string }>(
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

function mapSmtpRowToPublic(row: SmtpRow | null): PublicSmtpConfig {
  if (!row) {
    return {
      id: null,
      smtpHost: '',
      smtpPort: 587,
      encryption: 'STARTTLS',
      smtpUsername: '',
      hasPassword: false,
      senderName: DEFAULT_SENDER_NAME,
      senderEmail: '',
      replyToEmail: '',
      connectionTimeoutSec: 15,
      validateCertificates: true,
      isEnabled: false,
      source: 'NONE',
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
      updatedAt: null,
    };
  }
  return {
    id: row.id,
    smtpHost: row.smtp_host,
    smtpPort: Number(row.smtp_port),
    encryption: row.encryption,
    smtpUsername: row.smtp_username || '',
    hasPassword: Boolean(row.smtp_password_encrypted),
    senderName: row.sender_name || DEFAULT_SENDER_NAME,
    senderEmail: row.sender_email,
    replyToEmail: row.reply_to_email || '',
    connectionTimeoutSec: Number(row.connection_timeout_sec || 15),
    validateCertificates: Boolean(row.validate_certificates),
    isEnabled: Boolean(row.is_enabled),
    source: 'DATABASE',
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestMessage: row.last_test_message,
    updatedAt: row.updated_at,
  };
}

function readEnvSmtpRuntime(): ResolvedSmtpRuntime | null {
  const rawHost = (process.env.SMTP_HOST || '').trim();
  if (!rawHost || /CHANGE_ME|REPLACE_WITH|example\.com/i.test(rawHost)) return null;

  const portNum = Number(process.env.SMTP_PORT || 587);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 587;

  const rawEnc = (process.env.SMTP_ENCRYPTION || '').trim().toUpperCase();
  const rawSecure = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  let encryption: SmtpEncryption = 'STARTTLS';
  if (rawEnc === 'NONE' || rawEnc === 'SSL_TLS' || rawEnc === 'STARTTLS') {
    encryption = rawEnc;
  } else if (rawEnc === 'SSL' || rawEnc === 'TLS' || rawSecure === 'true' || rawSecure === '1') {
    encryption = 'SSL_TLS';
  } else if (rawSecure === 'false' && safePort === 25) {
    encryption = 'NONE';
  } else if (safePort === 465) {
    encryption = 'SSL_TLS';
  }

  const username = (process.env.SMTP_USERNAME || process.env.SMTP_USER || '').trim();
  const password = process.env.SMTP_PASSWORD ?? process.env.SMTP_PASS ?? '';
  const senderName = sanitizeHeaderText(process.env.SMTP_FROM_NAME || DEFAULT_SENDER_NAME);
  const senderEmail = (process.env.SMTP_FROM_EMAIL || process.env.SMTP_FROM || '').trim();
  const replyToEmail = (process.env.SMTP_REPLY_TO || '').trim();
  const timeoutSec = Number(process.env.SMTP_TIMEOUT_SEC || 15);
  const timeoutMs = Math.max(3000, Math.min(120000, (Number.isFinite(timeoutSec) ? timeoutSec : 15) * 1000));
  const rawValidateCerts = (process.env.SMTP_VALIDATE_CERTS || '').trim().toLowerCase();
  const validateCertificates = rawValidateCerts === 'false' || rawValidateCerts === '0' ? false : true;
  const rawEnabled = (process.env.SMTP_ENABLED || '').trim().toLowerCase();
  const isEnabled = rawEnabled === 'false' || rawEnabled === '0' ? false : Boolean(rawHost && isValidEmail(senderEmail));

  return {
    rowId: null,
    host: rawHost,
    port: safePort,
    encryption,
    username,
    password,
    senderName,
    senderEmail,
    replyToEmail,
    timeoutMs,
    validateCertificates,
    isEnabled,
  };
}

export async function getPublicSmtpConfig(db: DbClient): Promise<PublicSmtpConfig> {
  const row = await db.queryOne<SmtpRow>(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  if (row && row.smtp_host?.trim()) {
    return mapSmtpRowToPublic(row);
  }
  const envCfg = readEnvSmtpRuntime();
  if (envCfg) {
    return {
      id: null,
      smtpHost: envCfg.host,
      smtpPort: envCfg.port,
      encryption: envCfg.encryption,
      smtpUsername: envCfg.username,
      hasPassword: Boolean(envCfg.password),
      senderName: envCfg.senderName,
      senderEmail: envCfg.senderEmail,
      replyToEmail: envCfg.replyToEmail,
      connectionTimeoutSec: Math.round(envCfg.timeoutMs / 1000),
      validateCertificates: envCfg.validateCertificates,
      isEnabled: envCfg.isEnabled,
      source: 'ENVIRONMENT',
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestMessage: null,
      updatedAt: null,
    };
  }
  return mapSmtpRowToPublic(null);
}

export function validateSmtpConfigInput(input: SmtpConfigInput): string | null {
  if (!input.smtpHost || !isValidSmtpHost(input.smtpHost)) {
    return 'A valid SMTP host (hostname or IPv4 address) is required.';
  }
  const port = Number(input.smtpPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'SMTP port must be a valid integer between 1 and 65535 (e.g., 25, 465, or 587).';
  }
  if (!['NONE', 'SSL_TLS', 'STARTTLS'].includes(input.encryption)) {
    return 'Encryption must be NONE, SSL_TLS, or STARTTLS.';
  }
  if (!input.senderName || !sanitizeHeaderText(input.senderName)) {
    return 'Sender name is required.';
  }
  if (!input.senderEmail || !isValidEmail(input.senderEmail)) {
    return 'A valid official Sender Email address is required.';
  }
  if (input.replyToEmail && input.replyToEmail.trim() !== '' && !isValidEmail(input.replyToEmail)) {
    return 'Reply-To Email must be a valid email address.';
  }
  const timeout = Number(input.connectionTimeoutSec);
  if (!Number.isInteger(timeout) || timeout < 3 || timeout > 120) {
    return 'Connection timeout must be between 3 and 120 seconds.';
  }
  return null;
}

export async function saveSmtpConfig(
  db: DbClient,
  input: SmtpConfigInput,
  actorUserId: number
): Promise<PublicSmtpConfig> {
  const validationError = validateSmtpConfigInput(input);
  if (validationError) {
    throw new Error(`VALIDATION:${validationError}`);
  }

  const existing = await db.queryOne<SmtpRow>(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  const now = new Date().toISOString();

  let passwordEncrypted = existing?.smtp_password_encrypted ?? null;
  if (input.clearPassword) {
    passwordEncrypted = null;
  } else if (typeof input.smtpPassword === 'string' && input.smtpPassword.length > 0) {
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
    now,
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

export async function setSmtpEnabled(db: DbClient, isEnabled: boolean, actorUserId: number): Promise<PublicSmtpConfig> {
  const existing = await db.queryOne<SmtpRow>(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  if (!existing) {
    throw new Error('VALIDATION:Configure and save SMTP settings before enabling or disabling email delivery.');
  }
  await db.execute(
    `UPDATE smtp_configurations SET is_enabled = $1, updated_by = $2, updated_at = $3 WHERE id = $4`,
    [isEnabled ? 1 : 0, actorUserId, new Date().toISOString(), existing.id]
  );
  return getPublicSmtpConfig(db);
}

interface ResolvedSmtpRuntime {
  rowId: number | null;
  host: string;
  port: number;
  encryption: SmtpEncryption;
  username: string;
  password: string;
  senderName: string;
  senderEmail: string;
  replyToEmail: string;
  timeoutMs: number;
  validateCertificates: boolean;
  isEnabled: boolean;
}

async function resolveSmtpRuntime(db: DbClient, overrideInput?: Partial<SmtpConfigInput>): Promise<ResolvedSmtpRuntime | null> {
  const existing = await db.queryOne<SmtpRow>(`SELECT * FROM smtp_configurations ORDER BY id DESC LIMIT 1`);
  const hasDbConfig = Boolean(existing && existing.smtp_host && existing.smtp_host.trim());
  const envFallback = !hasDbConfig ? readEnvSmtpRuntime() : null;

  if (!hasDbConfig && !envFallback && !overrideInput?.smtpHost) return null;

  let password = '';
  if (overrideInput && typeof overrideInput.smtpPassword === 'string' && overrideInput.smtpPassword.length > 0) {
    password = overrideInput.smtpPassword;
  } else if (hasDbConfig && existing?.smtp_password_encrypted && !overrideInput?.clearPassword) {
    password = decryptSecret(existing.smtp_password_encrypted);
  } else if (envFallback && !overrideInput?.clearPassword) {
    password = envFallback.password;
  }

  const baseHost = hasDbConfig ? existing!.smtp_host : envFallback?.host ?? '';
  const basePort = hasDbConfig ? existing!.smtp_port : envFallback?.port ?? 587;
  const baseEnc = hasDbConfig ? existing!.encryption : envFallback?.encryption ?? 'STARTTLS';
  const baseUser = hasDbConfig ? existing!.smtp_username ?? '' : envFallback?.username ?? '';
  const baseSenderName = hasDbConfig ? existing!.sender_name : envFallback?.senderName ?? DEFAULT_SENDER_NAME;
  const baseSenderEmail = hasDbConfig ? existing!.sender_email : envFallback?.senderEmail ?? '';
  const baseReplyTo = hasDbConfig ? existing!.reply_to_email ?? '' : envFallback?.replyToEmail ?? '';
  const baseTimeoutSec = hasDbConfig
    ? existing!.connection_timeout_sec ?? 15
    : envFallback
      ? Math.round(envFallback.timeoutMs / 1000)
      : 15;
  const baseValidateCerts = hasDbConfig
    ? Boolean(existing!.validate_certificates ?? 1)
    : envFallback?.validateCertificates ?? true;
  const baseEnabled = hasDbConfig ? Boolean(existing!.is_enabled ?? 0) : envFallback?.isEnabled ?? false;

  return {
    rowId: hasDbConfig ? existing!.id : null,
    host: (overrideInput?.smtpHost ?? baseHost).trim(),
    port: Number(overrideInput?.smtpPort ?? basePort),
    encryption: (overrideInput?.encryption ?? baseEnc) as SmtpEncryption,
    username: (overrideInput?.smtpUsername ?? baseUser).trim(),
    password,
    senderName: sanitizeHeaderText(overrideInput?.senderName ?? baseSenderName),
    senderEmail: (overrideInput?.senderEmail ?? baseSenderEmail).trim(),
    replyToEmail: (overrideInput?.replyToEmail ?? baseReplyTo).trim(),
    timeoutMs: Math.max(3000, Math.min(120000, Number(overrideInput?.connectionTimeoutSec ?? baseTimeoutSec) * 1000)),
    validateCertificates:
      overrideInput?.validateCertificates !== undefined ? Boolean(overrideInput.validateCertificates) : baseValidateCerts,
    isEnabled: overrideInput?.isEnabled !== undefined ? Boolean(overrideInput.isEnabled) : baseEnabled,
  };
}

export type SmtpTransporterFactory = (options: SMTPTransport.Options) => Pick<Transporter<SMTPTransport.SentMessageInfo>, 'verify' | 'sendMail' | 'close'>;

let customTransportFactory: SmtpTransporterFactory | null = null;

export function setCustomSmtpTransportFactory(factory: SmtpTransporterFactory | null): void {
  customTransportFactory = factory;
}

function buildTransporter(runtime: ResolvedSmtpRuntime) {
  const transportOpts: SMTPTransport.Options = {
    host: runtime.host,
    port: runtime.port,
    secure: runtime.encryption === 'SSL_TLS',
    requireTLS: runtime.encryption === 'STARTTLS',
    ignoreTLS: runtime.encryption === 'NONE',
    connectionTimeout: runtime.timeoutMs,
    greetingTimeout: runtime.timeoutMs,
    socketTimeout: runtime.timeoutMs,
    tls: {
      rejectUnauthorized: runtime.validateCertificates,
      minVersion: 'TLSv1.2',
    },
    ...(runtime.username
      ? {
          auth: {
            user: runtime.username,
            pass: runtime.password,
          },
        }
      : {}),
  };

  if (customTransportFactory) {
    return customTransportFactory(transportOpts);
  }
  return nodemailer.createTransport(transportOpts);
}

export function interpolateTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    return key in variables ? variables[key] : '';
  });
}

export function renderOhbEmailHtml(params: {
  senderName: string;
  subject: string;
  bodyText: string;
  campaignYear?: string;
  campaignRound?: string;
  actionButtonUrl?: string;
  actionButtonLabel?: string;
  logoUrl?: string;
}): { html: string; text: string } {
  const safeSender = escapeHtml(params.senderName || DEFAULT_SENDER_NAME);
  const safeSubject = escapeHtml(params.subject);
  const paragraphs = params.bodyText
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split('\n').map((line) => {
        // Highlight http(s) links safely
        const urlMatch = line.match(/(https?:\/\/[^\s]+)/i);
        if (urlMatch) {
          const safeUrl = sanitizeSafeLink(urlMatch[1]);
          const before = escapeHtml(line.slice(0, urlMatch.index));
          const after = escapeHtml(line.slice((urlMatch.index || 0) + urlMatch[1].length));
          return `${before}<a href="${escapeHtml(safeUrl)}" style="color:#3A99CF;font-weight:bold;text-decoration:underline;word-break:break-all;">${escapeHtml(safeUrl)}</a>${after}`;
        }
        return escapeHtml(line);
      });
      return `<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1e293b;">${lines.join('<br/>')}</p>`;
    })
    .join('');

  const contextMeta = [
    params.campaignYear ? `Campaign Year: ${escapeHtml(params.campaignYear)}` : '',
    params.campaignRound ? `Round: ${escapeHtml(params.campaignRound)}` : '',
  ]
    .filter(Boolean)
    .join(' &middot; ');

  const safeActionUrl = params.actionButtonUrl ? sanitizeSafeLink(params.actionButtonUrl) : '';
  const safeActionLabel = escapeHtml(params.actionButtonLabel || 'Complete Account Setup');
  const safeLogoUrl = params.logoUrl ? sanitizeSafeLink(params.logoUrl) : '';
  const logoBadgeHtml = safeLogoUrl
    ? `<img src="${escapeHtml(safeLogoUrl)}" alt="Oromia Health Bureau Logo" width="40" height="40" style="display:block;width:40px;height:40px;object-fit:contain;border-radius:6px;border:1px solid #e2e8f0;background:#ffffff;" />`
    : `<div style="width:38px;height:38px;border-radius:6px;background-color:#485EA9;color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-weight:bold;font-size:13px;line-height:38px;text-align:center;border:2px solid #3A99CF;">OHB</div>`;

  const ctaHtml = safeActionUrl
    ? `<div style="margin:20px 0 8px 0;">
         <a href="${escapeHtml(safeActionUrl)}" style="display:inline-block;padding:12px 22px;background-color:#485EA9;color:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:6px;">${safeActionLabel}</a>
       </div>`
    : '';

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
          ${
            contextMeta
              ? `<tr><td style="padding:10px 24px;background-color:#F5F7FA;border-bottom:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:bold;color:#485EA9;">${contextMeta}</td></tr>`
              : ''
          }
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

  const text = `${params.senderName || DEFAULT_SENDER_NAME}\n${params.subject}\n\n${params.bodyText}\n\n--\nOromia Health Bureau · Polio Eradication & SIA Operations`;
  return { html, text };
}

export async function testSmtpConnection(
  db: DbClient,
  overrideInput?: Partial<SmtpConfigInput>
): Promise<{ ok: boolean; status: 'SUCCESS' | 'FAILED'; message: string; testedAt: string }> {
  const runtime = await resolveSmtpRuntime(db, overrideInput);
  const testedAt = new Date().toISOString();
  if (!runtime || !runtime.host) {
    return {
      ok: false,
      status: 'FAILED',
      message: 'SMTP host is not configured. Save or enter an SMTP host before testing.',
      testedAt,
    };
  }
  if (!isValidSmtpHost(runtime.host)) {
    return {
      ok: false,
      status: 'FAILED',
      message: 'SMTP host format is invalid.',
      testedAt,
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
    return { ok: true, status: 'SUCCESS', message: okMsg, testedAt };
  } catch (err) {
    const cleanMsg = sanitizeSmtpErrorMessage(err, [runtime.password]);
    if (runtime.rowId) {
      await db.execute(
        `UPDATE smtp_configurations SET last_tested_at = $1, last_test_status = 'FAILED', last_test_message = $2 WHERE id = $3`,
        [testedAt, cleanMsg, runtime.rowId]
      );
    }
    return { ok: false, status: 'FAILED', message: cleanMsg, testedAt };
  } finally {
    try {
      transporter.close?.();
    } catch {
      // ignore close errors
    }
  }
}

async function deliverSingleEmail(
  db: DbClient,
  runtime: ResolvedSmtpRuntime,
  params: {
    recipientEmail: string;
    recipientName?: string | null;
    subject: string;
    bodyText: string;
    notificationType: string;
    dedupKey?: string | null;
    triggeredByUserId?: number | null;
    campaignYear?: string;
    campaignRound?: string;
    actionButtonUrl?: string;
    actionButtonLabel?: string;
    logoUrl?: string;
    secretsToRedact?: string[];
  }
): Promise<{ logId: number; status: EmailDeliveryStatus; messageId: string | null; errorMessage: string | null }> {
  const now = new Date().toISOString();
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
      now,
    ]
  );

  if (!isValidEmail(cleanRecipient)) {
    const errMsg = 'Invalid recipient email address format.';
    await db.execute(
      `UPDATE email_delivery_logs SET delivery_status = 'FAILED', error_message = $1 WHERE id = $2`,
      [errMsg, logId]
    );
    return { logId, status: 'FAILED', messageId: null, errorMessage: errMsg };
  }

  const { html, text } = renderOhbEmailHtml({
    senderName: runtime.senderName,
    subject: cleanSubject,
    bodyText: params.bodyText,
    campaignYear: params.campaignYear,
    campaignRound: params.campaignRound,
    actionButtonUrl: params.actionButtonUrl,
    actionButtonLabel: params.actionButtonLabel,
    logoUrl: params.logoUrl,
  });

  const maxAttempts = 3;
  let lastError: unknown = null;
  const redactions = [runtime.password, ...(params.secretsToRedact || [])];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const transporter = buildTransporter(runtime);
    try {
      const info = await transporter.sendMail({
        from: `"${sanitizeHeaderText(runtime.senderName)}" <${runtime.senderEmail}>`,
        to: cleanRecipient,
        ...(runtime.replyToEmail ? { replyTo: runtime.replyToEmail } : {}),
        subject: cleanSubject,
        text,
        html,
        dsn: {
          id: `ohb-${logId}-${attempt}`,
          return: 'headers',
          notify: ['success', 'failure'],
          recipient: runtime.senderEmail,
        },
      });

      const accepted = Array.isArray(info.accepted) ? info.accepted.map((a) => String(a).toLowerCase()) : [];
      const rejected = Array.isArray(info.rejected) ? info.rejected.map((r) => String(r).toLowerCase()) : [];
      const serverResp = String(info.response || '').slice(0, 300);

      if (accepted.length === 0 || (rejected.includes(cleanRecipient) && !accepted.includes(cleanRecipient))) {
        const rejMsg = `Recipient rejected by mail server${serverResp ? `: ${serverResp}` : '.'}`;
        await db.execute(
          `UPDATE email_delivery_logs SET delivery_status = 'FAILED', attempt_count = $1, smtp_response = $2, error_message = $3 WHERE id = $4`,
          [attempt, serverResp || null, rejMsg, logId]
        );
        return { logId, status: 'FAILED', messageId: info.messageId || null, errorMessage: rejMsg };
      }

      // Distinguish relay acceptance (SENT) vs explicit DSN/final confirmation (DELIVERY_CONFIRMED)
      const hasDeliveryConfirmation = /\b250\s+2\.0\.0\b|\bDSN\b|delivery[- ]confirmed/i.test(serverResp);
      const finalStatus: EmailDeliveryStatus = hasDeliveryConfirmation ? 'DELIVERY_CONFIRMED' : 'SENT';
      const sentAt = new Date().toISOString();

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
          logId,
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
        // ignore
      }
    }
  }

  const cleanErr = sanitizeSmtpErrorMessage(lastError, redactions);
  await db.execute(
    `UPDATE email_delivery_logs SET delivery_status = 'FAILED', error_message = $1 WHERE id = $2`,
    [cleanErr, logId]
  );
  return { logId, status: 'FAILED', messageId: null, errorMessage: cleanErr };
}

export async function sendTestEmail(
  db: DbClient,
  params: {
    recipientEmail: string;
    actorUserId: number;
    actorName?: string;
    overrideInput?: Partial<SmtpConfigInput>;
  }
): Promise<{
  ok: boolean;
  status: EmailDeliveryStatus;
  logId: number | null;
  message: string;
}> {
  if (!isValidEmail(params.recipientEmail)) {
    return { ok: false, status: 'FAILED', logId: null, message: 'Enter a valid recipient email address.' };
  }
  const runtime = await resolveSmtpRuntime(db, params.overrideInput);
  if (!runtime || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return {
      ok: false,
      status: 'FAILED',
      logId: null,
      message: 'Configure and save a valid SMTP host and official Sender Email before sending a test email.',
    };
  }

  const result = await deliverSingleEmail(db, runtime, {
    recipientEmail: params.recipientEmail,
    recipientName: params.actorName || 'SMTP Test Recipient',
    subject: 'OHB-PCMS SMTP Configuration Test Email',
    bodyText: `This is an automated verification email from the Oromia Health Bureau Polio Campaign Management System (OHB-PCMS).\n\nSMTP Host: ${runtime.host}:${runtime.port} (${runtime.encryption})\nTested by: ${params.actorName || 'Super Administrator'}\nTimestamp: ${new Date().toISOString()}`,
    notificationType: 'TEST_EMAIL',
    triggeredByUserId: params.actorUserId,
  });

  if (result.status === 'FAILED') {
    return {
      ok: false,
      status: 'FAILED',
      logId: result.logId,
      message: result.errorMessage || 'Failed to deliver test email.',
    };
  }

  return {
    ok: true,
    status: result.status,
    logId: result.logId,
    message:
      result.status === 'DELIVERY_CONFIRMED'
        ? `Test email confirmed by SMTP server for ${params.recipientEmail}.`
        : `Test email accepted by SMTP server (status: ${result.status}) for ${params.recipientEmail}.`,
  };
}

export interface SendNotificationOptions {
  eventKey: NotificationEventKey;
  recipients?: Array<{ email: string; name?: string | null }>;
  variables?: Record<string, string | number | null | undefined>;
  dedupKey?: string;
  triggeredByUserId?: number | null;
  secretsToRedact?: string[];
}

export async function sendEmailNotification(
  db: DbClient,
  options: SendNotificationOptions
): Promise<{ skipped: boolean; reason?: string; sentCount: number; failedCount: number }> {
  const runtime = await resolveSmtpRuntime(db);
  if (!runtime || !runtime.isEnabled || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return { skipped: true, reason: 'SMTP_DISABLED_OR_UNCONFIGURED', sentCount: 0, failedCount: 0 };
  }

  const setting = await db.queryOne<{
    event_key: string;
    is_enabled: number;
    recipient_scope: 'TARGET_USER' | 'ADMINS' | 'COORDINATORS' | 'ALL_ACTIVE_USERS';
  }>(`SELECT event_key, is_enabled, recipient_scope FROM email_notification_settings WHERE event_key = $1`, [
    options.eventKey,
  ]);
  if (!setting || !setting.is_enabled) {
    return { skipped: true, reason: 'EVENT_DISABLED', sentCount: 0, failedCount: 0 };
  }

  const template = await db.queryOne<{
    subject_template: string;
    body_template: string;
    sender_name: string;
  }>(`SELECT subject_template, body_template, sender_name FROM email_templates WHERE event_key = $1`, [
    options.eventKey,
  ]);
  if (!template) {
    return { skipped: true, reason: 'TEMPLATE_NOT_FOUND', sentCount: 0, failedCount: 0 };
  }

  let recipientList = options.recipients ?? [];
  if (recipientList.length === 0) {
    if (setting.recipient_scope === 'ADMINS') {
      const rows = await db.query<{ email: string; full_name: string }>(
        `SELECT u.email, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND r.code IN ('SUPER_ADMIN','REGIONAL_ADMIN')`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    } else if (setting.recipient_scope === 'COORDINATORS') {
      const rows = await db.query<{ email: string; full_name: string }>(
        `SELECT u.email, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1 AND r.code IN ('SUPER_ADMIN','REGIONAL_ADMIN','REGIONAL_COORDINATOR','ZONE_COORDINATOR','WOREDA_ADMIN')`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    } else if (setting.recipient_scope === 'ALL_ACTIVE_USERS') {
      const rows = await db.query<{ email: string; full_name: string }>(
        `SELECT email, full_name FROM users WHERE is_active = 1`
      );
      recipientList = rows.map((r) => ({ email: r.email, name: r.full_name }));
    }
  }

  // Deduplicate recipient email addresses in-memory
  const uniqueMap = new Map<string, { email: string; name?: string | null }>();
  for (const r of recipientList) {
    const clean = r.email?.trim().toLowerCase();
    if (clean && isValidEmail(clean) && !uniqueMap.has(clean)) {
      uniqueMap.set(clean, { email: clean, name: r.name });
    }
  }
  const targets = Array.from(uniqueMap.values());
  if (targets.length === 0) {
    return { skipped: true, reason: 'NO_RECIPIENTS', sentCount: 0, failedCount: 0 };
  }

  // Query active campaign context as fallback for campaign_year / campaign_round placeholders
  let fallbackYear = '';
  let fallbackRound = '';
  if (!options.variables?.campaign_year || !options.variables?.campaign_round) {
    const activeCamp = await db.queryOne<{ campaign_year: number; round_label: string | null; round_number: number }>(
      `SELECT campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
    );
    if (activeCamp) {
      fallbackYear = String(activeCamp.campaign_year);
      fallbackRound = activeCamp.round_label || `Round ${activeCamp.round_number}`;
    }
  }

  const effectiveRuntime: ResolvedSmtpRuntime = {
    ...runtime,
    senderName: sanitizeHeaderText(template.sender_name || runtime.senderName),
  };

  let sentCount = 0;
  let failedCount = 0;

  for (const recipient of targets) {
    const perRecipientDedup = options.dedupKey ? `${options.dedupKey}::${recipient.email}` : undefined;
    if (perRecipientDedup) {
      const alreadyLogged = await db.queryOne<{ id: number }>(
        `SELECT id FROM email_delivery_logs WHERE dedup_key = $1 AND delivery_status IN ('QUEUED','SENT','DELIVERY_CONFIRMED')`,
        [perRecipientDedup]
      );
      if (alreadyLogged) {
        continue;
      }
    }

    const vars: Record<string, string> = {
      system_name: 'OHB-PCMS',
      user_name: recipient.name || recipient.email,
      campaign_year: String(options.variables?.campaign_year ?? fallbackYear),
      campaign_round: String(options.variables?.campaign_round ?? fallbackRound),
      submission_date: String(options.variables?.submission_date ?? new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'),
      reset_link: String(options.variables?.reset_link ?? ''),
    };
    if (options.variables) {
      for (const [k, v] of Object.entries(options.variables)) {
        if (v !== undefined && v !== null) vars[k] = String(v);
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
      secretsToRedact: options.secretsToRedact,
    });
    if (res.status === 'FAILED') failedCount++;
    else sentCount++;
  }

  return { skipped: false, sentCount, failedCount };
}

export async function sendUserInvitationEmail(
  db: DbClient,
  params: {
    recipientEmail: string;
    recipientName: string;
    username: string;
    roleName: string;
    geoScope: string;
    activationLink: string;
    expiresAt: string;
    expirationHours: number;
    baseAppUrl?: string;
    triggeredByUserId: number;
    secretsToRedact?: string[];
  }
): Promise<{
  ok: boolean;
  deliveryStatus: EmailDeliveryStatus;
  errorMessage: string | null;
  logId: number | null;
}> {
  const runtime = await resolveSmtpRuntime(db);
  if (!runtime || !runtime.isEnabled || !runtime.host || !isValidEmail(runtime.senderEmail)) {
    return {
      ok: false,
      deliveryStatus: 'FAILED',
      errorMessage:
        'SMTP email delivery is not configured or enabled. Configure SMTP in Email Settings or via server environment variables (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM_EMAIL), then click Resend Invitation.',
      logId: null,
    };
  }

  const eventSetting = await db.queryOne<{ is_enabled: number }>(
    `SELECT is_enabled FROM email_notification_settings WHERE event_key = 'USER_INVITATION'`
  );
  if (eventSetting && !eventSetting.is_enabled) {
    return {
      ok: false,
      deliveryStatus: 'FAILED',
      errorMessage:
        'User Invitation email notifications are currently disabled in Email Settings. Enable the "User Account Invitation & Activation" event and click Resend Invitation.',
      logId: null,
    };
  }

  const template = await db.queryOne<{
    subject_template: string;
    body_template: string;
    sender_name: string;
  }>(`SELECT subject_template, body_template, sender_name FROM email_templates WHERE event_key = 'USER_INVITATION'`);

  const defaultTpl = EMAIL_NOTIFICATION_EVENTS.find((e) => e.eventKey === 'USER_INVITATION')!;
  const subjectTpl = template?.subject_template || defaultTpl.subjectTemplate;
  const bodyTpl = template?.body_template || defaultTpl.bodyTemplate;

  const activeCamp = await db.queryOne<{ campaign_year: number; round_label: string | null; round_number: number }>(
    `SELECT campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
  );

  const vars: Record<string, string> = {
    system_name: 'OHB-PCMS',
    user_name: params.recipientName,
    username: params.username,
    role_name: params.roleName,
    geo_scope: params.geoScope,
    activation_link: params.activationLink,
    expires_at: params.expiresAt,
    expiration_hours: String(params.expirationHours),
    campaign_year: activeCamp ? String(activeCamp.campaign_year) : '',
    campaign_round: activeCamp ? activeCamp.round_label || `Round ${activeCamp.round_number}` : '',
    submission_date: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
  };

  const subject = interpolateTemplate(subjectTpl, vars);
  const bodyText = interpolateTemplate(bodyTpl, vars);

  let logoUrl: string | undefined;
  if (params.baseAppUrl) {
    const logoAsset = await db.queryOne<{ id: number }>(
      `SELECT id FROM branding_assets WHERE asset_slot IN ('primary_logo','login_logo') AND is_active = 1 LIMIT 1`
    );
    if (logoAsset) {
      logoUrl = `${params.baseAppUrl.replace(/\/$/, '')}/api/v1/branding/assets/primary_logo`;
    }
  }

  const effectiveRuntime: ResolvedSmtpRuntime = {
    ...runtime,
    senderName: sanitizeHeaderText(template?.sender_name || runtime.senderName),
  };

  const res = await deliverSingleEmail(db, effectiveRuntime, {
    recipientEmail: params.recipientEmail,
    recipientName: params.recipientName,
    subject,
    bodyText,
    notificationType: 'USER_INVITATION',
    triggeredByUserId: params.triggeredByUserId,
    campaignYear: vars.campaign_year,
    campaignRound: vars.campaign_round,
    actionButtonUrl: params.activationLink,
    actionButtonLabel: 'Activate OHB-PCMS Account & Set Password',
    logoUrl,
    secretsToRedact: params.secretsToRedact,
  });

  return {
    ok: res.status !== 'FAILED',
    deliveryStatus: res.status,
    errorMessage: res.errorMessage,
    logId: res.logId,
  };
}
