import express, { type NextFunction, type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, recordAuditLog } from '../middleware/auth.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';
import {
  DEFAULT_SENDER_NAME,
  EMAIL_NOTIFICATION_EVENTS,
  getPublicSmtpConfig,
  interpolateTemplate,
  isValidEmail,
  renderOhbEmailHtml,
  saveSmtpConfig,
  sendEmailNotification,
  sendTestEmail,
  setSmtpEnabled,
  testSmtpConnection,
  type NotificationEventKey,
  type SmtpConfigInput,
} from '../services/emailService.ts';

function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ detail: 'Authentication required.' });
    return;
  }
  if (user.roleCode !== 'SUPER_ADMIN') {
    res.status(403).json({ detail: 'Only Super Administrators can access SMTP and Email Configuration.' });
    return;
  }
  next();
}

export function createSmtpRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth, requireSuperAdmin);

  // Get current SMTP config (password never returned)
  router.get('/config', asyncHandler(async (_req: Request, res: Response) => {
    const config = await getPublicSmtpConfig(db);
    res.json({ config });
  }));

  // Save or update SMTP config
  router.put('/config', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const body = (req.body ?? {}) as SmtpConfigInput;
    try {
      const config = await saveSmtpConfig(db, body, actor.id);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'SMTP_CONFIG_SAVED',
        entityType: 'smtp_configurations',
        entityId: config.id ?? undefined,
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
          passwordCleared: Boolean(body.clearPassword),
        },
        req,
      });
      res.json({ config });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid SMTP configuration.';
      if (msg.startsWith('VALIDATION:')) {
        res.status(400).json({ detail: msg.slice('VALIDATION:'.length) });
        return;
      }
      res.status(500).json({ detail: 'Failed to save SMTP configuration.' });
    }
  }));

  // Enable / Disable SMTP delivery
  router.patch('/config/status', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const isEnabled = Boolean(req.body?.isEnabled);
    try {
      const config = await setSmtpEnabled(db, isEnabled, actor.id);
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: isEnabled ? 'SMTP_ENABLED' : 'SMTP_DISABLED',
        entityType: 'smtp_configurations',
        entityId: config.id ?? undefined,
        afterState: { isEnabled },
        req,
      });
      res.json({ config });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update SMTP status.';
      if (msg.startsWith('VALIDATION:')) {
        res.status(400).json({ detail: msg.slice('VALIDATION:'.length) });
        return;
      }
      res.status(500).json({ detail: 'Failed to update SMTP status.' });
    }
  }));

  // Test real SMTP connection & authentication
  router.post('/test-connection', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const override = req.body && typeof req.body === 'object' && req.body.smtpHost ? (req.body as Partial<SmtpConfigInput>) : undefined;
    const result = await testSmtpConnection(db, override);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SMTP_CONNECTION_TESTED',
      entityType: 'smtp_configurations',
      afterState: { ok: result.ok, status: result.status, message: result.message },
      req,
    });
    res.status(result.ok ? 200 : 422).json(result);
  }));

  // Send real test email
  router.post('/send-test-email', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const recipientEmail = String(req.body?.recipientEmail || '').trim();
    if (!isValidEmail(recipientEmail)) {
      res.status(400).json({ detail: 'A valid recipient email address is required.' });
      return;
    }
    const override = req.body?.smtpHost ? (req.body as Partial<SmtpConfigInput>) : undefined;
    const result = await sendTestEmail(db, {
      recipientEmail,
      actorUserId: actor.id,
      actorName: actor.fullName,
      overrideInput: override,
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SMTP_TEST_EMAIL_SENT',
      entityType: 'email_delivery_logs',
      entityId: result.logId ?? undefined,
      afterState: { recipientEmail, ok: result.ok, status: result.status },
      req,
    });
    res.status(result.ok ? 200 : 422).json(result);
  }));

  // List configurable email notification event settings
  router.get('/notifications', asyncHandler(async (_req: Request, res: Response) => {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT * FROM email_notification_settings`
    );
    const orderMap = new Map(EMAIL_NOTIFICATION_EVENTS.map((e, i) => [e.eventKey, i]));
    const sorted = rows
      .map((r) => ({
        eventKey: String(r.event_key),
        eventName: String(r.event_name),
        description: String(r.description || ''),
        isEnabled: Boolean(r.is_enabled),
        recipientScope: String(r.recipient_scope),
        updatedAt: r.updated_at ? String(r.updated_at) : null,
      }))
      .sort((a, b) => (orderMap.get(a.eventKey as NotificationEventKey) ?? 99) - (orderMap.get(b.eventKey as NotificationEventKey) ?? 99));
    res.json({ settings: sorted });
  }));

  // Update a notification event toggle or recipient scope
  router.patch('/notifications/:eventKey', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const eventKey = String(req.params.eventKey);
    const existing = await db.queryOne<Record<string, unknown>>(
      `SELECT * FROM email_notification_settings WHERE event_key = $1`,
      [eventKey]
    );
    if (!existing) {
      res.status(404).json({ detail: 'Notification event not found.' });
      return;
    }

    const { isEnabled, recipientScope } = req.body ?? {};
    const nextScope =
      recipientScope && ['TARGET_USER', 'ADMINS', 'COORDINATORS', 'ALL_ACTIVE_USERS'].includes(String(recipientScope))
        ? String(recipientScope)
        : String(existing.recipient_scope);
    const nextEnabled = isEnabled !== undefined ? (isEnabled ? 1 : 0) : Number(existing.is_enabled);
    const now = new Date().toISOString();

    await db.execute(
      `UPDATE email_notification_settings SET is_enabled = $1, recipient_scope = $2, updated_by = $3, updated_at = $4 WHERE event_key = $5`,
      [nextEnabled, nextScope, actor.id, now, eventKey]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'EMAIL_NOTIFICATION_SETTING_UPDATED',
      entityType: 'email_notification_settings',
      afterState: { eventKey, isEnabled: Boolean(nextEnabled), recipientScope: nextScope },
      req,
    });
    res.json({ ok: true, eventKey, isEnabled: Boolean(nextEnabled), recipientScope: nextScope });
  }));

  // List editable email templates
  router.get('/templates', asyncHandler(async (_req: Request, res: Response) => {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT t.event_key, t.subject_template, t.body_template, t.sender_name, t.updated_at,
              s.event_name, s.description, s.is_enabled
       FROM email_templates t
       LEFT JOIN email_notification_settings s ON s.event_key = t.event_key`
    );
    const orderMap = new Map(EMAIL_NOTIFICATION_EVENTS.map((e, i) => [e.eventKey, i]));
    const templates = rows
      .map((r) => ({
        eventKey: String(r.event_key),
        eventName: String(r.event_name || r.event_key),
        description: String(r.description || ''),
        isEnabled: r.is_enabled != null ? Boolean(r.is_enabled) : true,
        subjectTemplate: String(r.subject_template),
        bodyTemplate: String(r.body_template),
        senderName: String(r.sender_name || DEFAULT_SENDER_NAME),
        updatedAt: r.updated_at ? String(r.updated_at) : null,
      }))
      .sort((a, b) => (orderMap.get(a.eventKey as NotificationEventKey) ?? 99) - (orderMap.get(b.eventKey as NotificationEventKey) ?? 99));

    res.json({
      templates,
      availablePlaceholders: [
        '{{user_name}}',
        '{{campaign_year}}',
        '{{campaign_round}}',
        '{{submission_date}}',
        '{{system_name}}',
        '{{reset_link}}',
      ],
    });
  }));

  // Update editable email template
  router.put('/templates/:eventKey', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const eventKey = String(req.params.eventKey);
    const existing = await db.queryOne(`SELECT event_key FROM email_templates WHERE event_key = $1`, [eventKey]);
    if (!existing) {
      res.status(404).json({ detail: 'Email template not found.' });
      return;
    }

    const { subjectTemplate, bodyTemplate, senderName } = req.body ?? {};
    if (!subjectTemplate || !String(subjectTemplate).trim() || !bodyTemplate || !String(bodyTemplate).trim()) {
      res.status(400).json({ detail: 'Email subject and body templates are required.' });
      return;
    }

    const cleanSender = senderName ? String(senderName).replace(/[\r\n]+/g, ' ').trim() : DEFAULT_SENDER_NAME;
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE email_templates SET subject_template = $1, body_template = $2, sender_name = $3, updated_by = $4, updated_at = $5 WHERE event_key = $6`,
      [String(subjectTemplate).trim(), String(bodyTemplate).trim(), cleanSender, actor.id, now, eventKey]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'EMAIL_TEMPLATE_UPDATED',
      entityType: 'email_templates',
      afterState: { eventKey, senderName: cleanSender },
      req,
    });
    res.json({ ok: true });
  }));

  // Preview rendered OHB-branded email HTML safely on the server
  router.post('/templates/:eventKey/preview', asyncHandler(async (req: Request, res: Response) => {
    const { subjectTemplate, bodyTemplate, senderName } = req.body ?? {};
    const sampleVars: Record<string, string> = {
      user_name: 'Dr. Tolosa Regassa',
      username: 'tolosa.regassa',
      campaign_year: '2026',
      campaign_round: 'Round 1',
      submission_date: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      system_name: 'OHB-PCMS',
      reset_link: 'https://pcms.ohb.gov.et/reset?token=SAMPLE_TOKEN_PREVIEW',
      file_name: 'Oromia_Day1_SIA_Workbook.xlsx',
      imported_count: '258',
      error_summary: '2 woredas pending approval before daily cut-off.',
      alert_title: 'Cold-Chain Wastage Threshold Exceeded',
      alert_severity: 'CRITICAL',
      maintenance_window: 'Saturday 22:00 – 23:30 EAT (database index optimization)',
    };
    const subject = interpolateTemplate(String(subjectTemplate || ''), sampleVars);
    const bodyText = interpolateTemplate(String(bodyTemplate || ''), sampleVars);
    const rendered = renderOhbEmailHtml({
      senderName: String(senderName || DEFAULT_SENDER_NAME),
      subject,
      bodyText,
      campaignYear: sampleVars.campaign_year,
      campaignRound: sampleVars.campaign_round,
    });
    res.json({ subject, ...rendered });
  }));

  // Paginated Email Delivery Logs with search, date filters, status filters
  router.get('/logs', asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.max(5, Math.min(100, Number(req.query.pageSize || 20)));
    const search = req.query.search ? String(req.query.search).trim() : '';
    const status = req.query.status ? String(req.query.status).trim() : '';
    const notificationType = req.query.notificationType ? String(req.query.notificationType).trim() : '';
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom).trim() : '';
    const dateTo = req.query.dateTo ? String(req.query.dateTo).trim() : '';

    const clauses: string[] = ['1=1'];
    const params: unknown[] = [];
    let idx = 1;

    if (search) {
      clauses.push(`(LOWER(recipient_email) LIKE LOWER($${idx}) OR LOWER(subject) LIKE LOWER($${idx}) OR LOWER(COALESCE(error_message,'')) LIKE LOWER($${idx}))`);
      params.push(`%${search}%`);
      idx++;
    }
    if (status && ['QUEUED', 'SENT', 'DELIVERY_CONFIRMED', 'FAILED'].includes(status)) {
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

    const where = clauses.join(' AND ');
    const countRow = await db.queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM email_delivery_logs WHERE ${where}`,
      params
    );
    const total = Number(countRow?.total || 0);
    const offset = (page - 1) * pageSize;

    const logs = await db.query<Record<string, unknown>>(
      `SELECT id, recipient_email, recipient_name, subject, notification_type,
              delivery_status, attempt_count, provider_message_id, smtp_response,
              error_message, created_at, sent_at, confirmed_at
       FROM email_delivery_logs
       WHERE ${where}
       ORDER BY id DESC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...params, pageSize, offset]
    );

    const statusCounts = await db.query<{ delivery_status: string; cnt: number }>(
      `SELECT delivery_status, COUNT(*) AS cnt FROM email_delivery_logs GROUP BY delivery_status`
    );
    const stats = {
      queued: Number(statusCounts.find((s) => s.delivery_status === 'QUEUED')?.cnt || 0),
      sent: Number(statusCounts.find((s) => s.delivery_status === 'SENT')?.cnt || 0),
      confirmed: Number(statusCounts.find((s) => s.delivery_status === 'DELIVERY_CONFIRMED')?.cnt || 0),
      failed: Number(statusCounts.find((s) => s.delivery_status === 'FAILED')?.cnt || 0),
    };

    res.json({ logs, total, page, pageSize, stats });
  }));

  // Trigger Reporting Deadline Reminders or System Maintenance Notices via Central Email Service
  router.post('/dispatch-event', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { eventKey, messageSummary, campaignId } = req.body ?? {};
    if (!['REPORTING_DEADLINE_REMINDER', 'SYSTEM_MAINTENANCE'].includes(String(eventKey))) {
      res.status(400).json({ detail: 'Only REPORTING_DEADLINE_REMINDER or SYSTEM_MAINTENANCE can be dispatched manually.' });
      return;
    }

    let campaignYear = '';
    let campaignRound = '';
    let pendingSummary = String(messageSummary || '').trim();

    if (eventKey === 'REPORTING_DEADLINE_REMINDER') {
      const camp = campaignId
        ? await db.queryOne<{ id: number; campaign_year: number; round_label: string | null; round_number: number }>(
            `SELECT id, campaign_year, round_label, round_number FROM campaigns WHERE id = $1`,
            [Number(campaignId)]
          )
        : await db.queryOne<{ id: number; campaign_year: number; round_label: string | null; round_number: number }>(
            `SELECT id, campaign_year, round_label, round_number FROM campaigns WHERE status = 'ACTIVE' ORDER BY campaign_year DESC, round_number ASC LIMIT 1`
          );

      if (camp) {
        campaignYear = String(camp.campaign_year);
        campaignRound = camp.round_label || `Round ${camp.round_number}`;
        if (!pendingSummary) {
          const stats = await db.queryOne<{ total_reports: number; draft_reports: number }>(
            `SELECT COUNT(*) AS total_reports, SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports
             FROM daily_reports WHERE campaign_id = $1 AND settlement_id IS NULL`,
            [camp.id]
          );
          pendingSummary = `${Number(stats?.draft_reports || 0)} draft report(s) pending submission out of ${Number(stats?.total_reports || 0)} logged woreda reports.`;
        }
      }
    }

    if (eventKey === 'SYSTEM_MAINTENANCE' && !pendingSummary) {
      res.status(400).json({ detail: 'Please provide the maintenance schedule/message before dispatching.' });
      return;
    }

    const result = await sendEmailNotification(db, {
      eventKey: eventKey as NotificationEventKey,
      variables: {
        campaign_year: campaignYear || undefined,
        campaign_round: campaignRound || undefined,
        error_summary: pendingSummary,
        maintenance_window: pendingSummary,
      },
      triggeredByUserId: actor.id,
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: `EMAIL_EVENT_DISPATCHED_${eventKey}`,
      entityType: 'email_delivery_logs',
      afterState: result,
      req,
    });
    res.json(result);
  }));

  return router;
}
