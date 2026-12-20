import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  History,
  Lock,
  Mail,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign } from '../types/pcms.ts';

type SmtpEncryption = 'NONE' | 'SSL_TLS' | 'STARTTLS';
type SmtpTab = 'smtp' | 'notifications' | 'templates' | 'logs';

interface PublicSmtpConfig {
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

interface NotificationSettingItem {
  eventKey: string;
  eventName: string;
  description: string;
  isEnabled: boolean;
  recipientScope: string;
  updatedAt: string | null;
}

interface EmailTemplateItem {
  eventKey: string;
  eventName: string;
  description: string;
  isEnabled: boolean;
  subjectTemplate: string;
  bodyTemplate: string;
  senderName: string;
  updatedAt: string | null;
}

interface EmailDeliveryLogItem {
  id: number;
  recipient_email: string;
  recipient_name: string | null;
  subject: string;
  notification_type: string;
  delivery_status: 'QUEUED' | 'SENT' | 'DELIVERY_CONFIRMED' | 'FAILED';
  attempt_count: number;
  provider_message_id: string | null;
  smtp_response: string | null;
  error_message: string | null;
  created_at: string;
  sent_at: string | null;
  confirmed_at: string | null;
}

interface Props {
  campaign: Campaign | null;
}

const DEFAULT_SENDER = 'Oromia Health Bureau – OHB-PCMS';

const SCOPE_LABELS: Record<string, string> = {
  TARGET_USER: 'Target Account User',
  ADMINS: 'Super & Regional Administrators',
  COORDINATORS: 'Bureau, Regional & Zone Coordinators',
  ALL_ACTIVE_USERS: 'All Active Campaign Users',
};

function deliveryStatusStyle(status: string): string {
  switch (status) {
    case 'DELIVERY_CONFIRMED':
      return 'bg-[#485EA9]/10 text-[#485EA9] border-[#485EA9]/30';
    case 'SENT':
      return 'bg-[#3A99CF]/10 text-[#3A99CF] border-[#3A99CF]/30';
    case 'FAILED':
      return 'bg-[#D29441]/15 text-[#D29441] border-[#D29441]/40';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-300';
  }
}

function deliveryStatusLabel(status: string): string {
  switch (status) {
    case 'DELIVERY_CONFIRMED':
      return 'DELIVERY CONFIRMED';
    case 'SENT':
      return 'SENT (SERVER ACCEPTED)';
    case 'FAILED':
      return 'FAILED';
    default:
      return 'QUEUED';
  }
}

export function SmtpSettingsPage({ campaign }: Props) {
  const { user } = useAuth();
  const isSuperAdmin = user?.roleCode === 'SUPER_ADMIN';

  const [activeTab, setActiveTab] = useState<SmtpTab>('smtp');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // SMTP config form state (never hydrates saved password)
  const [savedConfig, setSavedConfig] = useState<PublicSmtpConfig | null>(null);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState<number>(587);
  const [encryption, setEncryption] = useState<SmtpEncryption>('STARTTLS');
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPasswordInput, setSmtpPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [clearPassword, setClearPassword] = useState(false);
  const [senderName, setSenderName] = useState(DEFAULT_SENDER);
  const [senderEmail, setSenderEmail] = useState('');
  const [replyToEmail, setReplyToEmail] = useState('');
  const [connectionTimeoutSec, setConnectionTimeoutSec] = useState<number>(15);
  const [validateCertificates, setValidateCertificates] = useState<boolean>(true);
  const [isEnabled, setIsEnabled] = useState<boolean>(false);

  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [connectionResult, setConnectionResult] = useState<{
    ok: boolean;
    status: string;
    message: string;
    testedAt?: string;
    messageId?: string | null;
  } | null>(null);

  // Notification event toggles
  const [notifications, setNotifications] = useState<NotificationSettingItem[]>([]);
  const [updatingEventKey, setUpdatingEventKey] = useState<string | null>(null);
  const [deadlineNote, setDeadlineNote] = useState('');
  const [maintenanceNote, setMaintenanceNote] = useState('');
  const [dispatchingEvent, setDispatchingEvent] = useState<string | null>(null);

  // Email Templates & Preview
  const [templates, setTemplates] = useState<EmailTemplateItem[]>([]);
  const [placeholders, setPlaceholders] = useState<string[]>([
    '{{user_name}}',
    '{{campaign_year}}',
    '{{campaign_round}}',
    '{{submission_date}}',
    '{{system_name}}',
    '{{reset_link}}',
  ]);
  const [selectedEventKey, setSelectedEventKey] = useState<string>('NEW_USER_CREATED');
  const [tplSubject, setTplSubject] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [tplSender, setTplSender] = useState(DEFAULT_SENDER);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [previewSubject, setPreviewSubject] = useState('');
  const [previewHtml, setPreviewHtml] = useState('');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  // Delivery Logs
  const [logs, setLogs] = useState<EmailDeliveryLogItem[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize] = useState(15);
  const [logStats, setLogStats] = useState({ queued: 0, sent: 0, confirmed: 0, failed: 0 });
  const [logSearch, setLogSearch] = useState('');
  const [logStatus, setLogStatus] = useState('');
  const [logType, setLogType] = useState('');
  const [logDateFrom, setLogDateFrom] = useState('');
  const [logDateTo, setLogDateTo] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  const hydrateConfigForm = useCallback((cfg: PublicSmtpConfig) => {
    setSavedConfig(cfg);
    setSmtpHost(cfg.smtpHost || '');
    setSmtpPort(cfg.smtpPort || 587);
    setEncryption(cfg.encryption || 'STARTTLS');
    setSmtpUsername(cfg.smtpUsername || '');
    setSmtpPasswordInput('');
    setClearPassword(false);
    setSenderName(cfg.senderName || DEFAULT_SENDER);
    setSenderEmail(cfg.senderEmail || '');
    setReplyToEmail(cfg.replyToEmail || '');
    setConnectionTimeoutSec(cfg.connectionTimeoutSec || 15);
    setValidateCertificates(cfg.validateCertificates !== false);
    setIsEnabled(cfg.isEnabled);
  }, []);

  const loadAllSettings = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [cfgRes, notifRes, tplRes] = await Promise.all([
        apiRequest<{ config: PublicSmtpConfig }>('/smtp/config'),
        apiRequest<{ settings: NotificationSettingItem[] }>('/smtp/notifications'),
        apiRequest<{ templates: EmailTemplateItem[]; availablePlaceholders: string[] }>('/smtp/templates'),
      ]);
      hydrateConfigForm(cfgRes.config);
      setNotifications(notifRes.settings);
      setTemplates(tplRes.templates);
      if (tplRes.availablePlaceholders?.length) {
        setPlaceholders(tplRes.availablePlaceholders);
      }
      if (tplRes.templates.length > 0) {
        const first = tplRes.templates.find((t) => t.eventKey === selectedEventKey) || tplRes.templates[0];
        setSelectedEventKey(first.eventKey);
        setTplSubject(first.subjectTemplate);
        setTplBody(first.bodyTemplate);
        setTplSender(first.senderName || DEFAULT_SENDER);
      }
      if (!testRecipient && user?.email) {
        setTestRecipient(user.email);
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to load SMTP configuration.',
      });
    } finally {
      setLoading(false);
    }
  }, [hydrateConfigForm, isSuperAdmin, selectedEventKey, testRecipient, user?.email]);

  const loadLogs = useCallback(
    async (targetPage = logsPage) => {
      if (!isSuperAdmin) return;
      setLoadingLogs(true);
      try {
        const q = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(logsPageSize),
        });
        if (logSearch.trim()) q.set('search', logSearch.trim());
        if (logStatus) q.set('status', logStatus);
        if (logType) q.set('notificationType', logType);
        if (logDateFrom) q.set('dateFrom', logDateFrom);
        if (logDateTo) q.set('dateTo', logDateTo);
        const res = await apiRequest<{
          logs: EmailDeliveryLogItem[];
          total: number;
          page: number;
          stats: { queued: number; sent: number; confirmed: number; failed: number };
        }>(`/smtp/logs?${q.toString()}`);
        setLogs(res.logs);
        setLogsTotal(res.total);
        setLogsPage(res.page);
        setLogStats(res.stats);
      } catch (err) {
        setFeedback({
          kind: 'error',
          text: err instanceof ApiError ? err.message : 'Failed to load email delivery logs.',
        });
      } finally {
        setLoadingLogs(false);
      }
    },
    [isSuperAdmin, logDateFrom, logDateTo, logSearch, logStatus, logType, logsPage, logsPageSize]
  );

  useEffect(() => {
    loadAllSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuperAdmin]);

  useEffect(() => {
    if (activeTab === 'logs') {
      loadLogs(logsPage);
    }
  }, [activeTab, loadLogs, logsPage]);

  const refreshTemplatePreview = useCallback(
    async (eventKey: string, subjectTemplate: string, bodyTemplate: string, sender: string) => {
      if (!eventKey) return;
      setLoadingPreview(true);
      try {
        const res = await apiRequest<{ subject: string; html: string }>(`/smtp/templates/${eventKey}/preview`, {
          method: 'POST',
          body: JSON.stringify({
            subjectTemplate,
            bodyTemplate,
            senderName: sender,
          }),
        });
        setPreviewSubject(res.subject);
        setPreviewHtml(res.html);
      } catch {
        // Ignore preview error during transient typing
      } finally {
        setLoadingPreview(false);
      }
    },
    []
  );

  useEffect(() => {
    if (activeTab === 'templates' && selectedEventKey && (tplSubject || tplBody)) {
      const timer = setTimeout(() => {
        void refreshTemplatePreview(selectedEventKey, tplSubject, tplBody, tplSender);
      }, 220);
      return () => clearTimeout(timer);
    }
  }, [activeTab, refreshTemplatePreview, selectedEventKey, tplBody, tplSender, tplSubject]);

  if (!isSuperAdmin) {
    return (
      <div className="bg-white border border-slate-200 rounded-md p-8 text-center space-y-2">
        <Lock className="h-8 w-8 text-[#D29441] mx-auto" />
        <h2 className="text-base font-bold text-[#485EA9]">Super Administrator Access Required</h2>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          SMTP server credentials, email notification policies, templates, and delivery logs are restricted exclusively to Super Administrators.
        </p>
      </div>
    );
  }

  function applyPortPreset(port: number, enc: SmtpEncryption) {
    setSmtpPort(port);
    setEncryption(enc);
  }

  function buildSmtpPayload(includeOverrides = true) {
    return {
      smtpHost: smtpHost.trim(),
      smtpPort: Number(smtpPort),
      encryption,
      smtpUsername: smtpUsername.trim(),
      ...(includeOverrides && smtpPasswordInput.length > 0 ? { smtpPassword: smtpPasswordInput } : {}),
      clearPassword,
      senderName: senderName.trim() || DEFAULT_SENDER,
      senderEmail: senderEmail.trim(),
      replyToEmail: replyToEmail.trim(),
      connectionTimeoutSec: Number(connectionTimeoutSec),
      validateCertificates,
      isEnabled,
    };
  }

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSavingSmtp(true);
    try {
      const res = await apiRequest<{ config: PublicSmtpConfig }>('/smtp/config', {
        method: 'PUT',
        body: JSON.stringify(buildSmtpPayload(true)),
      });
      hydrateConfigForm(res.config);
      setShowPassword(false);
      setFeedback({
        kind: 'success',
        text: 'SMTP configuration saved securely. Credentials are encrypted at rest and never returned to the browser.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to save SMTP configuration.',
      });
    } finally {
      setSavingSmtp(false);
    }
  }

  async function handleToggleSmtpEnabled(nextEnabled: boolean) {
    setFeedback(null);
    try {
      const res = await apiRequest<{ config: PublicSmtpConfig }>('/smtp/config/status', {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: nextEnabled }),
      });
      hydrateConfigForm(res.config);
      setFeedback({
        kind: 'success',
        text: nextEnabled
          ? 'SMTP email delivery enabled across OHB-PCMS.'
          : 'SMTP email delivery has been disabled.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to change SMTP delivery status.',
      });
    }
  }

  async function handleTestConnection() {
    setFeedback(null);
    setConnectionResult(null);
    setTestingConn(true);
    try {
      const res = await apiRequest<{ ok: boolean; status: string; message: string; testedAt: string }>(
        '/smtp/test-connection',
        {
          method: 'POST',
          body: JSON.stringify(smtpHost.trim() ? buildSmtpPayload(true) : {}),
        }
      );
      setConnectionResult(res);
      setFeedback({ kind: 'success', text: res.message });
      await loadAllSettings();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'SMTP connection test failed.';
      setConnectionResult({ ok: false, status: 'FAILED', message: msg });
      setFeedback({ kind: 'error', text: msg });
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSendTestEmail(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setConnectionResult(null);
    setSendingTest(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        status: string;
        message: string;
        messageId?: string | null;
      }>('/smtp/send-test-email', {
        method: 'POST',
        body: JSON.stringify({
          recipientEmail: testRecipient.trim(),
          ...(smtpHost.trim() ? buildSmtpPayload(true) : {}),
        }),
      });
      setConnectionResult({
        ok: res.ok,
        status: res.status,
        message: res.message,
        messageId: res.messageId,
      });
      setFeedback({ kind: 'success', text: res.message });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Test email delivery failed.';
      setConnectionResult({ ok: false, status: 'FAILED', message: msg });
      setFeedback({ kind: 'error', text: msg });
    } finally {
      setSendingTest(false);
    }
  }

  async function handleUpdateNotificationSetting(
    eventKey: string,
    patch: { isEnabled?: boolean; recipientScope?: string }
  ) {
    setUpdatingEventKey(eventKey);
    setFeedback(null);
    try {
      await apiRequest(`/smtp/notifications/${eventKey}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setNotifications((prev) =>
        prev.map((item) =>
          item.eventKey === eventKey
            ? {
                ...item,
                isEnabled: patch.isEnabled !== undefined ? patch.isEnabled : item.isEnabled,
                recipientScope: patch.recipientScope !== undefined ? patch.recipientScope : item.recipientScope,
              }
            : item
        )
      );
      setFeedback({ kind: 'success', text: 'Email notification policy updated.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update notification event setting.',
      });
    } finally {
      setUpdatingEventKey(null);
    }
  }

  async function handleManualDispatch(eventKey: 'REPORTING_DEADLINE_REMINDER' | 'SYSTEM_MAINTENANCE') {
    setDispatchingEvent(eventKey);
    setFeedback(null);
    try {
      const summary =
        eventKey === 'REPORTING_DEADLINE_REMINDER' ? deadlineNote.trim() : maintenanceNote.trim();
      const res = await apiRequest<{
        sentCount: number;
        failedCount: number;
        skipped?: boolean;
        reason?: string;
      }>('/smtp/dispatch-event', {
        method: 'POST',
        body: JSON.stringify({
          eventKey,
          messageSummary: summary || undefined,
          campaignId: campaign?.id,
        }),
      });
      if (res.skipped) {
        setFeedback({
          kind: 'error',
          text: `Dispatch skipped (${res.reason || 'SKIPPED'}). Ensure SMTP delivery and the notification event are both enabled.`,
        });
      } else {
        setFeedback({
          kind: res.failedCount > 0 && res.sentCount === 0 ? 'error' : 'success',
          text: `Notification processed: ${res.sentCount} email(s) sent, ${res.failedCount} failed. Check Delivery Logs for full tracking.`,
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to dispatch notification event.',
      });
    } finally {
      setDispatchingEvent(null);
    }
  }

  function handleSelectTemplate(tpl: EmailTemplateItem) {
    setSelectedEventKey(tpl.eventKey);
    setTplSubject(tpl.subjectTemplate);
    setTplBody(tpl.bodyTemplate);
    setTplSender(tpl.senderName || DEFAULT_SENDER);
  }

  function insertPlaceholder(token: string) {
    const el = bodyRef.current;
    if (!el) {
      setTplBody((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${token}`);
      return;
    }
    const start = el.selectionStart ?? tplBody.length;
    const end = el.selectionEnd ?? tplBody.length;
    const next = tplBody.slice(0, start) + token + tplBody.slice(end);
    setTplBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setSavingTemplate(true);
    setFeedback(null);
    try {
      await apiRequest(`/smtp/templates/${selectedEventKey}`, {
        method: 'PUT',
        body: JSON.stringify({
          subjectTemplate: tplSubject,
          bodyTemplate: tplBody,
          senderName: tplSender,
        }),
      });
      setTemplates((prev) =>
        prev.map((t) =>
          t.eventKey === selectedEventKey
            ? { ...t, subjectTemplate: tplSubject, bodyTemplate: tplBody, senderName: tplSender }
            : t
        )
      );
      setFeedback({ kind: 'success', text: 'Email template updated and active for future dispatches.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to save email template.',
      });
    } finally {
      setSavingTemplate(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(logsTotal / logsPageSize));

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-md p-8 text-center text-xs text-slate-600">
        Loading SMTP & Email Configuration...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Card */}
      <div className="bg-white border border-slate-200 rounded-md p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-[#3A99CF]" />
            <h1 className="text-lg font-bold text-[#485EA9] tracking-tight">
              System Settings · Email / SMTP Configuration
            </h1>
          </div>
          <p className="text-xs text-slate-600">
            Configure encrypted outbound mail transport, notification triggers, OHB email templates, and real delivery tracking logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div
            className={`px-3 py-1.5 rounded border font-bold inline-flex items-center gap-1.5 ${
              savedConfig?.isEnabled
                ? 'bg-[#3A99CF]/10 text-[#485EA9] border-[#3A99CF]/40'
                : 'bg-slate-100 text-slate-700 border-slate-300'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{savedConfig?.isEnabled ? 'SMTP Delivery: ACTIVE' : 'SMTP Delivery: DISABLED'}</span>
          </div>
          {savedConfig?.source === 'ENVIRONMENT' && (
            <div className="px-3 py-1.5 rounded border border-[#3A99CF]/40 bg-[#3A99CF]/10 text-[#485EA9] font-medium inline-flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5" />
              <span>Loaded from Server Env Vars</span>
            </div>
          )}
          {savedConfig?.hasPassword && (
            <div className="px-3 py-1.5 rounded border border-slate-200 bg-[#F5F7FA] text-slate-700 font-medium inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-[#3A99CF]" />
              <span>Credentials Encrypted at Rest</span>
            </div>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3 rounded-md border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.kind === 'error'
              ? 'bg-[#D29441]/10 border-[#D29441] text-slate-900'
              : 'bg-[#3A99CF]/10 border-[#3A99CF] text-[#485EA9]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-600 hover:text-slate-900 font-bold"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="flex flex-wrap border-b border-slate-200 bg-[#F5F7FA]/60 text-xs font-bold">
          {(
            [
              { id: 'smtp', label: 'SMTP Configuration & Testing', icon: Server },
              { id: 'notifications', label: 'Notification Events', icon: Bell },
              { id: 'templates', label: 'Email Templates & Preview', icon: FileText },
              { id: 'logs', label: 'Email Delivery Logs', icon: History },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-3 inline-flex items-center gap-2 border-b-2 transition-colors ${
                  active
                    ? 'border-[#485EA9] bg-white text-[#485EA9]'
                    : 'border-transparent text-slate-600 hover:text-[#485EA9]'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-[#3A99CF]' : 'text-slate-500'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: SMTP CONFIGURATION */}
        {activeTab === 'smtp' && (
          <div className="p-6 grid grid-cols-1 xl:grid-cols-3 gap-6">
            <form onSubmit={handleSaveSmtp} className="xl:col-span-2 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    SMTP Host <span className="text-[#D29441]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.ohb.gov.et"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-700">
                      SMTP Port <span className="text-[#D29441]">*</span>
                    </label>
                    <div className="flex items-center gap-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => applyPortPreset(25, 'NONE')}
                        className="px-1.5 py-0.5 border border-slate-300 rounded hover:border-[#3A99CF] text-slate-600"
                      >
                        25
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPortPreset(465, 'SSL_TLS')}
                        className="px-1.5 py-0.5 border border-slate-300 rounded hover:border-[#3A99CF] text-slate-600"
                      >
                        465
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPortPreset(587, 'STARTTLS')}
                        className="px-1.5 py-0.5 border border-slate-300 rounded hover:border-[#3A99CF] text-slate-600"
                      >
                        587
                      </button>
                    </div>
                  </div>
                  <input
                    type="number"
                    required
                    min={1}
                    max={65535}
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded tabular-nums focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Encryption <span className="text-[#D29441]">*</span>
                  </label>
                  <select
                    value={encryption}
                    onChange={(e) => setEncryption(e.target.value as SmtpEncryption)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
                  >
                    <option value="STARTTLS">STARTTLS (Recommended · Port 587)</option>
                    <option value="SSL_TLS">SSL/TLS (Implicit TLS · Port 465)</option>
                    <option value="NONE">None (Unencrypted · Port 25)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Connection Timeout (seconds)
                  </label>
                  <input
                    type="number"
                    required
                    min={3}
                    max={120}
                    value={connectionTimeoutSec}
                    onChange={(e) => setConnectionTimeoutSec(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded tabular-nums focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">SMTP Username</label>
                  <input
                    type="text"
                    value={smtpUsername}
                    onChange={(e) => setSmtpUsername(e.target.value)}
                    placeholder="noreply@ohb.gov.et"
                    autoComplete="off"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-700">SMTP Password</label>
                    {savedConfig?.hasPassword && (
                      <span className="text-[11px] font-medium text-[#3A99CF]">
                        Stored securely (hidden)
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={smtpPasswordInput}
                      onChange={(e) => {
                        setSmtpPasswordInput(e.target.value);
                        if (e.target.value) setClearPassword(false);
                      }}
                      placeholder={
                        savedConfig?.hasPassword
                          ? '•••••••••••• (leave blank to keep stored password)'
                          : 'Enter SMTP password'
                      }
                      autoComplete="new-password"
                      className="w-full pr-10 px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide SMTP password' : 'Show SMTP password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-[#485EA9]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {savedConfig?.hasPassword && (
                    <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={clearPassword}
                        onChange={(e) => {
                          setClearPassword(e.target.checked);
                          if (e.target.checked) setSmtpPasswordInput('');
                        }}
                      />
                      <span>Remove stored SMTP password on save</span>
                    </label>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Sender Name <span className="text-[#D29441]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    placeholder={DEFAULT_SENDER}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Sender Email <span className="text-[#D29441]">*</span>
                  </label>
                  <input
                    type="email"
                    required
                    value={senderEmail}
                    onChange={(e) => setSenderEmail(e.target.value)}
                    placeholder="noreply@ohb.gov.et"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Reply-To Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={replyToEmail}
                    onChange={(e) => setReplyToEmail(e.target.value)}
                    placeholder="polio.support@ohb.gov.et"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>
              </div>

              <div className="bg-[#F5F7FA] border border-slate-200 rounded p-4 flex flex-wrap items-center justify-between gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    onChange={(e) => setIsEnabled(e.target.checked)}
                  />
                  <span>Enable SMTP Email Delivery</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={validateCertificates}
                    onChange={(e) => setValidateCertificates(e.target.checked)}
                  />
                  <span>Verify TLS/SSL Server Certificates (Recommended)</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={savingSmtp}
                  className="px-4 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                >
                  {savingSmtp
                    ? 'Saving Configuration...'
                    : savedConfig?.id
                      ? 'Update Configuration'
                      : 'Save Configuration'}
                </button>

                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testingConn}
                  className="px-4 py-2 border border-[#3A99CF] text-[#485EA9] hover:bg-[#3A99CF]/10 text-xs font-bold rounded transition-colors disabled:opacity-50"
                >
                  {testingConn ? 'Testing Connection...' : 'Test Connection'}
                </button>

                {savedConfig?.id && (
                  <button
                    type="button"
                    onClick={() => handleToggleSmtpEnabled(!savedConfig.isEnabled)}
                    className={`px-4 py-2 border text-xs font-bold rounded transition-colors ${
                      savedConfig.isEnabled
                        ? 'border-[#D29441] text-[#D29441] hover:bg-[#D29441]/10'
                        : 'border-[#3A99CF] text-[#3A99CF] hover:bg-[#3A99CF]/10'
                    }`}
                  >
                    {savedConfig.isEnabled ? 'Disable SMTP Delivery' : 'Enable SMTP Delivery'}
                  </button>
                )}
              </div>
            </form>

            {/* Right Panel: Connection Status & Send Test Email */}
            <div className="space-y-4">
              <div className="border border-slate-200 rounded-md p-4 bg-[#F5F7FA]/60 space-y-3">
                <h2 className="text-sm font-bold text-[#485EA9]">Connection & Delivery Status</h2>

                {connectionResult ? (
                  <div
                    className={`p-3 rounded border text-xs space-y-1 ${
                      connectionResult.ok
                        ? 'bg-white border-[#3A99CF] text-[#485EA9]'
                        : 'bg-[#D29441]/10 border-[#D29441] text-slate-900'
                    }`}
                  >
                    <div className="font-bold flex items-center gap-1.5">
                      {connectionResult.ok ? (
                        <CheckCircle2 className="h-4 w-4 text-[#3A99CF]" />
                      ) : (
                        <XCircle className="h-4 w-4 text-[#D29441]" />
                      )}
                      <span>{connectionResult.status}</span>
                    </div>
                    <p className="text-slate-700 leading-relaxed">{connectionResult.message}</p>
                    {connectionResult.messageId && (
                      <p className="text-[11px] font-mono text-slate-500 break-all">
                        Message-ID: {connectionResult.messageId}
                      </p>
                    )}
                  </div>
                ) : savedConfig?.lastTestedAt ? (
                  <div className="p-3 rounded border border-slate-200 bg-white text-xs space-y-1">
                    <div className="font-bold text-slate-800">
                      Last Check: {savedConfig.lastTestStatus}
                    </div>
                    <p className="text-slate-600">{savedConfig.lastTestMessage}</p>
                    <p className="text-[11px] text-slate-400 tabular-nums">
                      {new Date(savedConfig.lastTestedAt).toLocaleString()}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    No SMTP connection test recorded yet. Enter host details and click <strong>Test Connection</strong>.
                  </p>
                )}
              </div>

              <form onSubmit={handleSendTestEmail} className="border border-slate-200 rounded-md p-4 bg-white space-y-3">
                <div className="flex items-center gap-2">
                  <Send className="h-4 w-4 text-[#3A99CF]" />
                  <h3 className="text-sm font-bold text-[#485EA9]">Send Test Email</h3>
                </div>
                <p className="text-xs text-slate-600">
                  Verifies actual SMTP relay handshake and delivers a live OHB-PCMS test email.
                </p>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Recipient Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={testRecipient}
                    onChange={(e) => setTestRecipient(e.target.value)}
                    placeholder="coordinator@ohb.gov.et"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={sendingTest}
                  className="w-full py-2 px-3 bg-[#3A99CF] hover:bg-[#485EA9] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                >
                  {sendingTest ? 'Sending Test Email...' : 'Send Test Email'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* TAB 2: NOTIFICATION EVENTS */}
        {activeTab === 'notifications' && (
          <div className="p-6 space-y-6">
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-[#F5F7FA] text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3 font-bold">Notification Event</th>
                    <th className="py-2.5 px-3 font-bold">Description</th>
                    <th className="py-2.5 px-3 font-bold">Recipient Scope</th>
                    <th className="py-2.5 px-3 font-bold text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {notifications.map((item) => (
                    <tr key={item.eventKey} className="hover:bg-[#F5F7FA]/60">
                      <td className="py-3 px-3 font-bold text-slate-900 whitespace-nowrap">
                        {item.eventName}
                        <div className="text-[11px] font-mono font-normal text-slate-400">
                          {item.eventKey}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-600 max-w-md">{item.description}</td>
                      <td className="py-3 px-3">
                        <select
                          value={item.recipientScope}
                          disabled={updatingEventKey === item.eventKey}
                          onChange={(e) =>
                            handleUpdateNotificationSetting(item.eventKey, {
                              recipientScope: e.target.value,
                            })
                          }
                          aria-label={`Recipient scope for ${item.eventName}`}
                          className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-700 focus:outline-none focus:border-[#3A99CF]"
                        >
                          {Object.entries(SCOPE_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          type="button"
                          disabled={updatingEventKey === item.eventKey}
                          onClick={() =>
                            handleUpdateNotificationSetting(item.eventKey, {
                              isEnabled: !item.isEnabled,
                            })
                          }
                          className={`px-3 py-1 rounded border text-xs font-bold transition-colors ${
                            item.isEnabled
                              ? 'bg-[#485EA9] text-white border-[#485EA9] hover:bg-[#3A99CF] hover:border-[#3A99CF]'
                              : 'bg-white text-slate-600 border-slate-300 hover:border-[#485EA9]'
                          }`}
                        >
                          {item.isEnabled ? 'Enabled' : 'Disabled'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Operational Broadcast Dispatchers */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-md p-4 space-y-3 bg-[#F5F7FA]/40">
                <h3 className="text-sm font-bold text-[#485EA9]">Send Reporting Deadline Reminder</h3>
                <p className="text-xs text-slate-600">
                  Dispatches reminder emails to coordinators for {campaign ? `${campaign.campaign_year} ${campaign.round_label || `Round ${campaign.round_number}`}` : 'the active campaign'}.
                </p>
                <input
                  type="text"
                  value={deadlineNote}
                  onChange={(e) => setDeadlineNote(e.target.value)}
                  placeholder="Optional custom note (auto-summarizes pending drafts if blank)"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
                />
                <button
                  type="button"
                  disabled={dispatchingEvent === 'REPORTING_DEADLINE_REMINDER'}
                  onClick={() => handleManualDispatch('REPORTING_DEADLINE_REMINDER')}
                  className="px-4 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                >
                  {dispatchingEvent === 'REPORTING_DEADLINE_REMINDER'
                    ? 'Sending Reminders...'
                    : 'Send Deadline Reminder'}
                </button>
              </div>

              <div className="border border-slate-200 rounded-md p-4 space-y-3 bg-[#F5F7FA]/40">
                <h3 className="text-sm font-bold text-[#485EA9]">Send System Maintenance Notification</h3>
                <p className="text-xs text-slate-600">
                  Notifies configured users about scheduled OHB-PCMS maintenance windows or updates.
                </p>
                <input
                  type="text"
                  value={maintenanceNote}
                  onChange={(e) => setMaintenanceNote(e.target.value)}
                  placeholder="e.g., Saturday 22:00 – 23:00 EAT scheduled database maintenance"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
                />
                <button
                  type="button"
                  disabled={dispatchingEvent === 'SYSTEM_MAINTENANCE'}
                  onClick={() => handleManualDispatch('SYSTEM_MAINTENANCE')}
                  className="px-4 py-2 bg-[#3A99CF] hover:bg-[#485EA9] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                >
                  {dispatchingEvent === 'SYSTEM_MAINTENANCE'
                    ? 'Sending Notice...'
                    : 'Send Maintenance Notice'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: EDITABLE EMAIL TEMPLATES */}
        {activeTab === 'templates' && (
          <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-4 border border-slate-200 rounded-md overflow-hidden">
              <div className="bg-[#F5F7FA] px-3 py-2.5 border-b border-slate-200 text-xs font-bold text-[#485EA9]">
                Notification Templates
              </div>
              <div className="divide-y divide-slate-200">
                {templates.map((tpl) => {
                  const selected = tpl.eventKey === selectedEventKey;
                  return (
                    <button
                      key={tpl.eventKey}
                      type="button"
                      onClick={() => handleSelectTemplate(tpl)}
                      className={`w-full text-left px-3 py-2.5 text-xs transition-colors ${
                        selected ? 'bg-[#485EA9] text-white font-bold' : 'hover:bg-[#F5F7FA] text-slate-800'
                      }`}
                    >
                      <div className="truncate">{tpl.eventName}</div>
                      <div className={`text-[11px] font-mono ${selected ? 'text-white/80' : 'text-slate-400'}`}>
                        {tpl.eventKey}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-8 space-y-5">
              <form onSubmit={handleSaveTemplate} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Sender Name</label>
                    <input
                      type="text"
                      required
                      value={tplSender}
                      onChange={(e) => setTplSender(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Email Subject Template</label>
                    <input
                      type="text"
                      required
                      value={tplSubject}
                      onChange={(e) => setTplSubject(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label className="text-xs font-bold text-slate-700">Email Body Content</label>
                    <div className="flex flex-wrap items-center gap-1">
                      {placeholders.map((ph) => (
                        <button
                          key={ph}
                          type="button"
                          onClick={() => insertPlaceholder(ph)}
                          className="px-2 py-0.5 text-[11px] font-mono border border-slate-300 bg-[#F5F7FA] hover:border-[#3A99CF] hover:text-[#485EA9] rounded"
                        >
                          {ph}
                        </button>
                      ))}
                    </div>
                  </div>
                  <textarea
                    ref={bodyRef}
                    required
                    rows={7}
                    value={tplBody}
                    onChange={(e) => setTplBody(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-[#3A99CF]"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="submit"
                    disabled={savingTemplate}
                    className="px-4 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
                  >
                    {savingTemplate ? 'Saving Template...' : 'Save Email Template'}
                  </button>
                  <button
                    type="button"
                    onClick={() => refreshTemplatePreview(selectedEventKey, tplSubject, tplBody, tplSender)}
                    className="px-3 py-2 border border-slate-300 text-xs font-bold text-slate-700 hover:border-[#485EA9] rounded"
                  >
                    Refresh Preview
                  </button>
                </div>
              </form>

              {/* Sandboxed Live OHB Email Preview */}
              <div className="border border-slate-200 rounded-md overflow-hidden">
                <div className="bg-[#F5F7FA] px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-bold text-[#485EA9]">OHB Branded Email Preview</span>
                    {previewSubject && (
                      <span className="ml-2 text-slate-600">· Subject: {previewSubject}</span>
                    )}
                  </div>
                  {loadingPreview && <span className="text-[11px] text-slate-500">Rendering...</span>}
                </div>
                <iframe
                  title="OHB Email Template Preview"
                  sandbox=""
                  srcDoc={previewHtml}
                  className="w-full h-[380px] bg-white border-0"
                />
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: EMAIL DELIVERY LOGS */}
        {activeTab === 'logs' && (
          <div className="p-6 space-y-5">
            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="border border-slate-200 rounded-md p-3 bg-white">
                <div className="text-[11px] font-bold text-slate-500">QUEUED</div>
                <div className="text-xl font-bold text-slate-800 tabular-nums mt-0.5">{logStats.queued}</div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-white">
                <div className="text-[11px] font-bold text-[#3A99CF]">SENT (ACCEPTED)</div>
                <div className="text-xl font-bold text-[#3A99CF] tabular-nums mt-0.5">{logStats.sent}</div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-white">
                <div className="text-[11px] font-bold text-[#485EA9]">DELIVERY CONFIRMED</div>
                <div className="text-xl font-bold text-[#485EA9] tabular-nums mt-0.5">{logStats.confirmed}</div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-white">
                <div className="text-[11px] font-bold text-[#D29441]">FAILED</div>
                <div className="text-xl font-bold text-[#D29441] tabular-nums mt-0.5">{logStats.failed}</div>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 bg-[#F5F7FA] border border-slate-200 rounded-md p-3 text-xs">
              <input
                type="text"
                value={logSearch}
                onChange={(e) => {
                  setLogSearch(e.target.value);
                  setLogsPage(1);
                }}
                placeholder="Search recipient, subject, error..."
                className="lg:col-span-2 px-2.5 py-1.5 border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
              />
              <select
                value={logType}
                onChange={(e) => {
                  setLogType(e.target.value);
                  setLogsPage(1);
                }}
                aria-label="Filter by notification type"
                className="px-2.5 py-1.5 border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
              >
                <option value="">All Notification Types</option>
                {notifications.map((n) => (
                  <option key={n.eventKey} value={n.eventKey}>
                    {n.eventName}
                  </option>
                ))}
                <option value="TEST_EMAIL">Test Email</option>
              </select>
              <select
                value={logStatus}
                onChange={(e) => {
                  setLogStatus(e.target.value);
                  setLogsPage(1);
                }}
                aria-label="Filter by delivery status"
                className="px-2.5 py-1.5 border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
              >
                <option value="">All Statuses</option>
                <option value="QUEUED">Queued</option>
                <option value="SENT">Sent (Server Accepted)</option>
                <option value="DELIVERY_CONFIRMED">Delivery Confirmed</option>
                <option value="FAILED">Failed</option>
              </select>
              <input
                type="date"
                value={logDateFrom}
                onChange={(e) => {
                  setLogDateFrom(e.target.value);
                  setLogsPage(1);
                }}
                aria-label="Date from"
                className="px-2.5 py-1.5 border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
              />
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={logDateTo}
                  onChange={(e) => {
                    setLogDateTo(e.target.value);
                    setLogsPage(1);
                  }}
                  aria-label="Date to"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white focus:outline-none focus:border-[#3A99CF]"
                />
                <button
                  type="button"
                  onClick={() => loadLogs(logsPage)}
                  title="Refresh delivery logs"
                  className="p-1.5 border border-slate-300 bg-white rounded hover:border-[#485EA9] text-slate-600"
                >
                  <RefreshCw className={`h-4 w-4 ${loadingLogs ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Table */}
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-[#F5F7FA] text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3 font-bold">Date / Time</th>
                    <th className="py-2.5 px-3 font-bold">Recipient</th>
                    <th className="py-2.5 px-3 font-bold">Subject</th>
                    <th className="py-2.5 px-3 font-bold">Notification Type</th>
                    <th className="py-2.5 px-3 font-bold">Delivery Status</th>
                    <th className="py-2.5 px-3 font-bold">Error Message / Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No email delivery logs match the current filters.
                      </td>
                    </tr>
                  ) : (
                    logs.map((row) => (
                      <tr key={row.id} className="hover:bg-[#F5F7FA]/60 align-top">
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-600">
                          {new Date(row.created_at).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900">{row.recipient_email}</div>
                          {row.recipient_name && (
                            <div className="text-[11px] text-slate-500">{row.recipient_name}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-800 max-w-xs break-words">{row.subject}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {row.notification_type}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-block px-2 py-0.5 border rounded text-[11px] font-bold ${deliveryStatusStyle(
                              row.delivery_status
                            )}`}
                          >
                            {deliveryStatusLabel(row.delivery_status)}
                          </span>
                          <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            Attempts: {row.attempt_count}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 max-w-sm break-words">
                          {row.error_message ? (
                            <span className="text-[#D29441] font-medium">{row.error_message}</span>
                          ) : row.smtp_response ? (
                            <span className="text-[11px] text-slate-500">{row.smtp_response}</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span className="tabular-nums">
                Showing {logs.length} of {logsTotal} records (Page {logsPage} of {totalPages})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={logsPage <= 1}
                  onClick={() => setLogsPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 border border-slate-300 rounded bg-white hover:border-[#485EA9] disabled:opacity-40 font-bold"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={logsPage >= totalPages}
                  onClick={() => setLogsPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 border border-slate-300 rounded bg-white hover:border-[#485EA9] disabled:opacity-40 font-bold"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
