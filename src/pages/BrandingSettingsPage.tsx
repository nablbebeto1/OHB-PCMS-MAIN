import React, { useCallback, useEffect, useState } from 'react';
import {
  Eye,
  History,
  Image as ImageIcon,
  Palette,
  PlayCircle,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { PolioPreloader } from '../components/PolioPreloader.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import {
  type BrandingAssetSlot,
  type BrandingSettings,
  type PreloaderAnimationSize,
  type PreloaderAnimationStyle,
  type PreloaderBgStyle,
  type PreloaderConfig,
  useBranding,
} from '../context/BrandingContext.tsx';
import { apiRequest, ApiError, getAccessToken, resolveApiBase } from '../lib/api.ts';

interface BrandingHistoryRow {
  id: number;
  action: string;
  actor_username: string;
  created_at: string;
}

const LOGO_SLOTS: Array<{
  slot: BrandingAssetSlot;
  title: string;
  guidance: string;
  accept: string;
}> = [
  {
    slot: 'primary_logo',
    title: 'Primary System Logo',
    guidance: 'Main header, Command Room, and report headers. Transparent PNG or SVG recommended (max 5 MB).',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'secondary_logo',
    title: 'Secondary / Partner Emblem',
    guidance: 'Optional co-branding emblem for institutional reports and banners.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'login_logo',
    title: 'Login Page Logo',
    guidance: 'Displayed above the sign-in form. Falls back to Primary Logo if unset.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'sidebar_logo',
    title: 'Sidebar / Navigation Logo',
    guidance: 'Displayed in top-left desktop navigation sidebar. Falls back to Primary Logo.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'mobile_logo',
    title: 'Mobile Compact Logo',
    guidance: 'Compact icon displayed on narrow mobile header bars.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'footer_logo',
    title: 'Footer Emblem',
    guidance: 'Optional small emblem displayed beside the footer organization line.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'login_background',
    title: 'Login Page Background Image',
    guidance: 'Subtle full-bleed backdrop behind the sign-in card (PNG/JPG/WEBP).',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
];

const FAVICON_SLOTS: Array<{
  slot: BrandingAssetSlot;
  title: string;
  guidance: string;
  accept: string;
}> = [
  {
    slot: 'favicon_ico',
    title: 'Favicon (.ico / .png)',
    guidance: 'Standard browser tab icon (32x32 or 16x16 .ico / .png).',
    accept: '.ico,.png,.svg',
  },
  {
    slot: 'favicon_png',
    title: 'Standard PNG Icon (192x192)',
    guidance: 'Used for crisp tab icons and Web App Manifest home shortcuts.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
  {
    slot: 'favicon_svg',
    title: 'Vector SVG Favicon',
    guidance: 'Scalable browser vector icon (highest priority when present).',
    accept: '.svg,.png',
  },
  {
    slot: 'apple_touch_icon',
    title: 'Apple Touch / Mobile Icon (512x512)',
    guidance: 'Used for iOS/Android home-screen bookmarks and PWA manifest.',
    accept: '.png,.svg,.jpg,.jpeg,.webp',
  },
];

const COLOR_FIELDS: Array<{ key: keyof BrandingSettings; label: string; hint: string }> = [
  { key: 'primaryColor', label: 'Primary Accent Color', hint: 'OHB Blue default: #3A99CF' },
  { key: 'secondaryColor', label: 'Secondary / Brand Deep Color', hint: 'OHB Deep Blue default: #485EA9' },
  { key: 'accentColor', label: 'Warning / Highlight Accent', hint: 'OHB Deep Orange default: #D29441' },
  { key: 'buttonBg', label: 'Primary Button Background', hint: 'Default: #485EA9' },
  { key: 'buttonTextColor', label: 'Primary Button Text', hint: 'Default: #FFFFFF' },
  { key: 'sidebarBg', label: 'Sidebar Surface', hint: 'Light default: #FFFFFF' },
  { key: 'headerBg', label: 'Header Surface', hint: 'Light default: #FFFFFF' },
  { key: 'dashboardBg', label: 'Dashboard Canvas Background', hint: 'Neutral gray default: #F5F7FA' },
  { key: 'cardBg', label: 'Card Surface', hint: 'Default: #FFFFFF' },
  { key: 'cardBorderColor', label: 'Card Border Color', hint: 'Default: #E2E8F0' },
  { key: 'textPrimary', label: 'Primary Text Color', hint: 'Default: #0F172A' },
  { key: 'textSecondary', label: 'Secondary Text Color', hint: 'Default: #475569' },
  { key: 'footerBg', label: 'Footer Background', hint: 'Default: #FFFFFF' },
  { key: 'footerTextColor', label: 'Footer Text Color', hint: 'Default: #475569' },
];

export function BrandingSettingsPage() {
  const { user } = useAuth();
  const {
    savedBranding,
    savedPreloader,
    preloaderDefaults,
    activeCampaign,
    assets,
    defaults,
    isPreviewing,
    refreshBranding,
    applyPreview,
    clearPreview,
    getLogoUrl,
  } = useBranding();

  const [tab, setTab] = useState<'logos' | 'colors' | 'identity' | 'preloader' | 'preview'>('logos');
  const [draft, setDraft] = useState<BrandingSettings>(savedBranding);
  const [preloaderDraft, setPreloaderDraft] = useState<PreloaderConfig>(savedPreloader);
  const [showPreloaderPreview, setShowPreloaderPreview] = useState(false);
  const [history, setHistory] = useState<BrandingHistoryRow[]>([]);
  const [pendingPreviews, setPendingPreviews] = useState<Partial<Record<BrandingAssetSlot, string>>>({});
  const [pendingFiles, setPendingFiles] = useState<Partial<Record<BrandingAssetSlot, File>>>({});
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setDraft(savedBranding);
  }, [savedBranding]);

  useEffect(() => {
    setPreloaderDraft(savedPreloader);
  }, [savedPreloader]);

  const loadHistory = useCallback(async () => {
    if (user?.roleCode !== 'SUPER_ADMIN') return;
    try {
      const res = await apiRequest<{ history: BrandingHistoryRow[] }>('/branding/history');
      setHistory(res.history);
    } catch {
      // Non-blocking
    }
  }, [user?.roleCode]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  if (user?.roleCode !== 'SUPER_ADMIN') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex items-center gap-3 text-sm text-slate-700">
        <ShieldAlert className="h-5 w-5 text-[#D29441]" />
        <span>403 Restricted: Branding &amp; Appearance administration is limited strictly to Super Administrators.</span>
      </div>
    );
  }

  function updateField<K extends keyof BrandingSettings>(key: K, val: BrandingSettings[K]) {
    setDraft((prev) => ({ ...prev, [key]: val }));
  }

  function updatePreloaderField<K extends keyof PreloaderConfig>(key: K, val: PreloaderConfig[K]) {
    setPreloaderDraft((prev) => ({ ...prev, [key]: val }));
  }

  function handleSelectFile(slot: BrandingAssetSlot, file: File | null) {
    setError(null);
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('Selected file exceeds 5 MB maximum upload size.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPendingPreviews((prev) => ({ ...prev, [slot]: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
    setPendingFiles((prev) => ({ ...prev, [slot]: file }));
  }

  async function handleUploadSlot(slot: BrandingAssetSlot) {
    const file = pendingFiles[slot];
    if (!file) return;
    setBusySlot(slot);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const token = getAccessToken();
      const res = await fetch(`${resolveApiBase()}/branding/assets/${slot}`, {
        method: 'POST',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Requested-With': 'OHB-PCMS',
        },
        credentials: 'include',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload failed.');
      setPendingFiles((prev) => {
        const next = { ...prev };
        delete next[slot];
        return next;
      });
      setPendingPreviews((prev) => {
        const next = { ...prev };
        delete next[slot];
        return next;
      });
      await refreshBranding();
      await loadHistory();
      setMessage(`Updated asset slot "${slot.replace(/_/g, ' ')}" cleanly.`);
    } catch (err) {
      setError((err as Error).message || 'Failed to upload asset.');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleDeleteSlot(slot: BrandingAssetSlot) {
    setBusySlot(slot);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/branding/assets/${slot}`, { method: 'DELETE' });
      await refreshBranding();
      await loadHistory();
      setMessage(`Restored default asset for "${slot.replace(/_/g, ' ')}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove asset.');
    } finally {
      setBusySlot(null);
    }
  }

  async function handleSave(publish: boolean) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(publish ? '/branding/publish' : '/branding/settings', {
        method: publish ? 'POST' : 'PUT',
        body: JSON.stringify({ ...draft, preloader: preloaderDraft }),
      });
      clearPreview();
      await refreshBranding();
      await loadHistory();
      setMessage(
        publish
          ? 'Branding and animated preloader published across the entire OHB-PCMS workspace.'
          : 'Branding and preloader draft configuration saved to database.'
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save branding configuration.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePreloaderOnly() {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/branding/preloader', {
        method: 'PUT',
        body: JSON.stringify(preloaderDraft),
      });
      await refreshBranding();
      await loadHistory();
      setMessage('Animated Preloader settings saved to database.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save preloader configuration.');
    } finally {
      setSaving(false);
    }
  }

  async function handleResetPreloaderDefaults() {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/branding/preloader/reset', {
        method: 'POST',
      });
      await refreshBranding();
      await loadHistory();
      setMessage('Animated Preloader settings reset to official OHB defaults.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset preloader settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRestoreOfficialDefaults(resetAssets: boolean) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/branding/restore-default', {
        method: 'POST',
        body: JSON.stringify({ resetAssets }),
      });
      clearPreview();
      setPendingFiles({});
      setPendingPreviews({});
      await refreshBranding();
      await loadHistory();
      setMessage('Restored official Oromia Health Bureau branding defaults (#3A99CF / #485EA9 / #D29441).');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to restore defaults.');
    } finally {
      setSaving(false);
    }
  }

  function renderAssetCard(item: (typeof LOGO_SLOTS)[number]) {
    const existing = assets[item.slot];
    const localPreview = pendingPreviews[item.slot];
    const hasPending = Boolean(pendingFiles[item.slot]);
    const displaySrc = localPreview || existing?.url || (item.slot === 'primary_logo' ? '/assets/ohb-logo.svg' : '');

    return (
      <div key={item.slot} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-3">
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-900">{item.title}</h4>
              <p className="text-[11px] text-slate-500 mt-0.5">{item.guidance}</p>
            </div>
            <span className="text-[10px] font-mono px-1.5 py-0.5 border border-slate-200 bg-slate-50 text-slate-600 rounded shrink-0">
              {existing ? 'CUSTOM' : 'DEFAULT'}
            </span>
          </div>

          <div className="h-24 bg-[#F5F7FA] border border-dashed border-slate-300 rounded flex items-center justify-center p-2 overflow-hidden">
            {displaySrc ? (
              <img
                src={displaySrc}
                alt={item.title}
                onError={(e) => {
                  if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                    e.currentTarget.src = '/assets/ohb-logo.svg';
                  }
                }}
                className="max-h-20 max-w-full object-contain"
              />
            ) : (
              <span className="text-[11px] text-slate-400">Uses Primary System Logo / No Custom File</span>
            )}
          </div>

          {existing && (
            <div className="text-[11px] text-slate-600 font-mono tabular-nums flex flex-wrap gap-x-3 gap-y-0.5">
              <span>{existing.originalFilename}</span>
              <span>{(existing.fileSizeBytes / 1024).toFixed(1)} KB</span>
              {existing.widthPx && existing.heightPx && (
                <span>
                  {existing.widthPx}x{existing.heightPx}px
                </span>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2 border-t border-slate-100">
          <input
            type="file"
            accept={item.accept}
            onChange={(e) => handleSelectFile(item.slot, e.target.files?.[0] || null)}
            className="block w-full text-[11px] text-slate-600 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border file:border-slate-300 file:bg-slate-50 file:text-[11px] file:font-medium hover:file:bg-slate-100"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!hasPending || busySlot === item.slot}
              onClick={() => handleUploadSlot(item.slot)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-40 transition-colors"
            >
              <Upload className="h-3 w-3" />
              <span>{busySlot === item.slot ? 'Uploading...' : existing ? 'Replace Asset' : 'Upload Asset'}</span>
            </button>
            {existing && (
              <button
                type="button"
                disabled={busySlot === item.slot}
                onClick={() => handleDeleteSlot(item.slot)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-[#D29441] text-[#D29441] hover:bg-[#D29441]/10 rounded transition-colors"
              >
                <Trash2 className="h-3 w-3" />
                <span>Restore Default</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">System Administration · Branding &amp; Appearance</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Self-service logo slots, favicons, OHB palette customization, typography, login screen copy, and live preview
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (isPreviewing) {
                clearPreview();
              } else {
                applyPreview(draft, preloaderDraft);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded border transition-colors ${
              isPreviewing
                ? 'border-[#D29441] bg-[#D29441]/10 text-[#D29441]'
                : 'border-[#3A99CF] text-[#485EA9] bg-white hover:bg-[#F5F7FA]'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>{isPreviewing ? 'Stop Live Preview' : 'Preview Live in Shell'}</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-slate-300 bg-white text-slate-800 hover:border-[#485EA9] rounded disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>Save Draft</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-50 transition-colors"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Publishing...' : 'Save & Publish Branding'}</span>
          </button>
        </div>
      </div>

      {isPreviewing && (
        <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900 flex items-center justify-between gap-3">
          <span>
            <strong>Live Preview Active:</strong> Unsaved theme changes are currently previewed across your workspace. Click <strong>Save &amp; Publish Branding</strong> to persist for all users, or <strong>Discard</strong>.
          </span>
          <button
            type="button"
            onClick={() => {
              clearPreview();
              setDraft(savedBranding);
              setPreloaderDraft(savedPreloader);
            }}
            className="px-2.5 py-1 bg-white border border-slate-300 rounded text-xs font-bold"
          >
            Discard Preview
          </button>
        </div>
      )}

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">{message}</div>}

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs">
        {[
          { id: 'logos' as const, label: 'Logos & Favicons', icon: ImageIcon },
          { id: 'colors' as const, label: 'Colors & UI Appearance', icon: Palette },
          { id: 'identity' as const, label: 'System Identity & Login Page', icon: Type },
          { id: 'preloader' as const, label: 'Animated Preloader', icon: PlayCircle },
          { id: 'preview' as const, label: 'Live Preview & Revision History', icon: History },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
                active ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'logos' && (
        <div className="space-y-6">
          <div>
            <h3 className="text-sm font-bold text-[#485EA9] mb-3">Institutional Logos &amp; Login Backdrop (7 Slots)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {LOGO_SLOTS.map(renderAssetCard)}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-bold text-[#485EA9] mb-3">Browser Favicons &amp; Mobile App Icons (4 Slots)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {FAVICON_SLOTS.map(renderAssetCard)}
            </div>
          </div>
        </div>
      )}

      {tab === 'colors' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div>
                <h3 className="text-sm font-bold text-slate-900">OHB Light-Mode Palette &amp; Component Surface Tokens</h3>
                <p className="text-xs text-slate-500">
                  Official palette defaults: OHB Blue (#3A99CF), Deep Blue (#485EA9), Deep Orange (#D29441), White &amp; Neutral Grays
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    primaryColor: defaults.primaryColor,
                    secondaryColor: defaults.secondaryColor,
                    accentColor: defaults.accentColor,
                    sidebarBg: defaults.sidebarBg,
                    headerBg: defaults.headerBg,
                    buttonBg: defaults.buttonBg,
                    buttonTextColor: defaults.buttonTextColor,
                    dashboardBg: defaults.dashboardBg,
                    cardBg: defaults.cardBg,
                    cardBorderColor: defaults.cardBorderColor,
                    textPrimary: defaults.textPrimary,
                    textSecondary: defaults.textSecondary,
                    footerBg: defaults.footerBg,
                    footerTextColor: defaults.footerTextColor,
                  }))
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded hover:border-[#485EA9]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset Palette to Official OHB Colors</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              {COLOR_FIELDS.map((field) => {
                const value = String(draft[field.key] || '#FFFFFF');
                return (
                  <div key={String(field.key)} className="p-3 border border-slate-200 rounded bg-[#F5F7FA]/50 space-y-1.5">
                    <label className="block font-bold text-slate-800">{field.label}</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#3A99CF'}
                        onChange={(e) => updateField(field.key, e.target.value.toUpperCase() as never)}
                        className="h-8 w-10 border border-slate-300 rounded cursor-pointer bg-white p-0.5"
                      />
                      <input
                        type="text"
                        value={value}
                        onChange={(e) => updateField(field.key, e.target.value.toUpperCase() as never)}
                        className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded bg-white font-mono text-xs"
                      />
                    </div>
                    <div className="text-[11px] text-slate-500">{field.hint}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900">Typography, Logo Sizing &amp; Structural Styling</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Heading Font</label>
                <select
                  value={draft.headingFont}
                  onChange={(e) => updateField('headingFont', e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Arial Bold">Arial Bold (Official OHB)</option>
                  <option value="System Sans Bold">System Sans Bold</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Body Font</label>
                <select
                  value={draft.bodyFont}
                  onChange={(e) => updateField('bodyFont', e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="Arial Regular">Arial Regular (Official OHB)</option>
                  <option value="System Sans Regular">System Sans Regular</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1 tabular-nums">
                  Border Radius ({draft.borderRadiusPx}px)
                </label>
                <input
                  type="range"
                  min={0}
                  max={16}
                  value={draft.borderRadiusPx}
                  onChange={(e) => updateField('borderRadiusPx', Number(e.target.value))}
                  className="w-full mt-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1 tabular-nums">
                  Logo Max Height ({draft.logoMaxHeightPx}px)
                </label>
                <input
                  type="range"
                  min={24}
                  max={80}
                  value={draft.logoMaxHeightPx}
                  onChange={(e) => updateField('logoMaxHeightPx', Number(e.target.value))}
                  className="w-full mt-2"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs pt-2">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Header Style</label>
                <select
                  value={draft.headerStyle}
                  onChange={(e) => updateField('headerStyle', e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="light">Light Bordered</option>
                  <option value="tinted">Tinted Accent Strip</option>
                  <option value="bordered">Minimal Hairline</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Card Surface Style</label>
                <select
                  value={draft.cardStyle}
                  onChange={(e) => updateField('cardStyle', e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="bordered">Clean Bordered (Recommended)</option>
                  <option value="elevated">Soft Shadow</option>
                  <option value="flat">Flat Surface</option>
                </select>
              </div>
              <div className="lg:col-span-2 flex items-end">
                <label className="inline-flex items-center gap-2 text-xs text-slate-800 font-medium py-2">
                  <input
                    type="checkbox"
                    checked={draft.showFooterBranding}
                    onChange={(e) => updateField('showFooterBranding', e.target.checked)}
                  />
                  <span>Display institutional footer branding across authenticated workspace pages</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'identity' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#485EA9] pb-2 border-b border-slate-200">
              System Identity, Metadata &amp; Footer Copy
            </h3>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Short System Name</label>
              <input
                type="text"
                value={draft.systemName}
                onChange={(e) => updateField('systemName', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Full System Name</label>
              <input
                type="text"
                value={draft.fullName}
                onChange={(e) => updateField('fullName', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Organization Name</label>
                <input
                  type="text"
                  value={draft.organizationName}
                  onChange={(e) => updateField('organizationName', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Manifest Short Name</label>
                <input
                  type="text"
                  value={draft.shortName}
                  onChange={(e) => updateField('shortName', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Tagline / Metadata Description</label>
              <input
                type="text"
                value={draft.tagline}
                onChange={(e) => updateField('tagline', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Official Footer Text</label>
              <input
                type="text"
                value={draft.footerText}
                onChange={(e) => updateField('footerText', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Contact Information (Optional)</label>
                <input
                  type="text"
                  value={draft.contactInfo}
                  onChange={(e) => updateField('contactInfo', e.target.value)}
                  placeholder="e.g., eoc@ohb.gov.et"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Copyright Notice</label>
                <input
                  type="text"
                  value={draft.copyrightText}
                  onChange={(e) => updateField('copyrightText', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#485EA9] pb-2 border-b border-slate-200">
              Login Page Text &amp; Announcement Banner
            </h3>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Login Welcome Heading</label>
              <input
                type="text"
                value={draft.loginWelcomeHeading}
                onChange={(e) => updateField('loginWelcomeHeading', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Login Subtitle</label>
              <input
                type="text"
                value={draft.loginSubtitle}
                onChange={(e) => updateField('loginSubtitle', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Login Operational Description</label>
              <textarea
                rows={3}
                value={draft.loginDescription}
                onChange={(e) => updateField('loginDescription', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Optional Login Announcement Banner</label>
              <textarea
                rows={2}
                value={draft.loginAnnouncement}
                onChange={(e) => updateField('loginAnnouncement', e.target.value)}
                placeholder="Leave blank to hide announcement banner on Login screen"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Login Page Footer Text</label>
              <input
                type="text"
                value={draft.loginFooterText}
                onChange={(e) => updateField('loginFooterText', e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
          </div>
        </div>
      )}

      {tab === 'preloader' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-slate-200">
              <div>
                <h3 className="text-sm font-bold text-[#485EA9]">
                  Animated Preloader Management · Pre-Login OHB Vaccination Intro
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure the full-screen 10-second animated polio vaccination introduction shown once per browser load before the Sign In screen.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPreloaderPreview(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-[#3A99CF] text-[#485EA9] bg-white hover:bg-[#F5F7FA] rounded transition-colors"
                >
                  <PlayCircle className="h-3.5 w-3.5" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setPreloaderDraft(savedPreloader)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-700 hover:border-slate-400 rounded disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleResetPreloaderDefaults}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold border border-[#D29441] text-[#D29441] hover:bg-[#D29441]/10 rounded disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset to Default</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSavePreloaderOnly}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-[#485EA9] text-[#485EA9] bg-white hover:bg-[#F5F7FA] rounded disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>Save Changes</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSave(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-50 transition-colors"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{saving ? 'Publishing...' : 'Publish Changes'}</span>
                </button>
              </div>
            </div>

            {/* Dynamic OHB Logo & Active Campaign Sync Status */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 border border-slate-200 rounded bg-[#F5F7FA]/60 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="h-14 w-14 bg-white border border-slate-200 rounded flex items-center justify-center p-1.5 shrink-0">
                    <img
                      src={getLogoUrl('login_logo', true)}
                      alt="Active Preloader Logo"
                      onError={(e) => {
                        if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                          e.currentTarget.src = '/assets/ohb-logo.svg';
                        }
                      }}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900">Synchronized OHB Logo</div>
                    <div className="text-[11px] text-slate-600 mt-0.5">
                      Automatically displays your uploaded Login / Primary OHB logo with aspect-ratio preservation.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('logos')}
                  className="px-2.5 py-1.5 text-[11px] font-bold border border-[#3A99CF] text-[#485EA9] bg-white hover:bg-[#3A99CF]/10 rounded shrink-0"
                >
                  Change Logo
                </button>
              </div>

              <div className="p-4 border border-slate-200 rounded bg-[#F5F7FA]/60 flex flex-col justify-center gap-2">
                <label className="inline-flex items-center gap-2 font-bold text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preloaderDraft.enabled}
                    onChange={(e) => updatePreloaderField('enabled', e.target.checked)}
                  />
                  <span>Enable Animated Preloader before Login Screen</span>
                </label>
                <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preloaderDraft.showCampaignInfo}
                    onChange={(e) => updatePreloaderField('showCampaignInfo', e.target.checked)}
                  />
                  <span>Show Active Campaign Year &amp; Round dynamically</span>
                </label>
                {activeCampaign?.campaignYear && (
                  <div className="text-[11px] text-[#485EA9] font-medium tabular-nums">
                    Active Campaign Feed: {activeCampaign.campaignYear} · {activeCampaign.roundLabel}
                    {activeCampaign.name ? ` · ${activeCampaign.name}` : ''}
                  </div>
                )}
              </div>
            </div>

            {/* Timing, Style, Background, Size */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block font-bold text-slate-800 mb-1 tabular-nums">
                  Duration ({preloaderDraft.durationSec} seconds)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={3}
                    max={30}
                    value={preloaderDraft.durationSec}
                    onChange={(e) => updatePreloaderField('durationSec', Number(e.target.value))}
                    className="flex-1"
                  />
                  <input
                    type="number"
                    min={3}
                    max={30}
                    value={preloaderDraft.durationSec}
                    onChange={(e) =>
                      updatePreloaderField(
                        'durationSec',
                        Math.min(30, Math.max(3, Number(e.target.value) || preloaderDefaults.durationSec))
                      )
                    }
                    className="w-16 px-2 py-1.5 border border-slate-300 rounded font-mono text-center tabular-nums"
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-1">Default: 10 seconds (recommended)</p>
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">Animation Style</label>
                <select
                  value={preloaderDraft.animationStyle}
                  onChange={(e) => updatePreloaderField('animationStyle', e.target.value as PreloaderAnimationStyle)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="opv_vaccination">OPV Vaccination &amp; Dropper Storyboard</option>
                  <option value="child_immunization">Child Immunization &amp; Shield Focus</option>
                  <option value="community_outreach">Community Outreach &amp; Vaccine Carrier</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">Background Style</label>
                <select
                  value={preloaderDraft.bgStyle}
                  onChange={(e) => updatePreloaderField('bgStyle', e.target.value as PreloaderBgStyle)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="ohb_light">OHB Light Neutral Gray (#F5F7FA)</option>
                  <option value="soft_sky">Soft OHB Sky Tint</option>
                  <option value="clean_white">Official Clean White (#FFFFFF)</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">Animation &amp; Crest Size</label>
                <select
                  value={preloaderDraft.animationSize}
                  onChange={(e) => updatePreloaderField('animationSize', e.target.value as PreloaderAnimationSize)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="compact">Compact (Mobile / Low-Res)</option>
                  <option value="standard">Standard (Desktop &amp; Tablet)</option>
                  <option value="large">Large (Command Room Display)</option>
                </select>
              </div>
            </div>

            {/* Editable Storyboard Messages */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
              <div>
                <label className="block font-bold text-slate-800 mb-1">0–2s · Welcome Title</label>
                <input
                  type="text"
                  maxLength={120}
                  value={preloaderDraft.welcomeTitle}
                  onChange={(e) => updatePreloaderField('welcomeTitle', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">0–2s · Welcome Subtitle</label>
                <input
                  type="text"
                  maxLength={160}
                  value={preloaderDraft.welcomeSubtitle}
                  onChange={(e) => updatePreloaderField('welcomeSubtitle', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">5–7s · Child Protection Message</label>
                <input
                  type="text"
                  maxLength={160}
                  value={preloaderDraft.vaccinationMessage}
                  onChange={(e) => updatePreloaderField('vaccinationMessage', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-800 mb-1">7–9s · Campaign Slogan</label>
                <input
                  type="text"
                  maxLength={160}
                  value={preloaderDraft.campaignSlogan}
                  onChange={(e) => updatePreloaderField('campaignSlogan', e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'preview' && (
        <div className="space-y-6">
          {/* Interactive Miniature Live Preview */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Workspace &amp; Login Live Preview</h3>
                <p className="text-xs text-slate-500">Reflects your current draft colors, typography, radius, and logos prior to publishing.</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleRestoreOfficialDefaults(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border border-[#D29441] text-[#D29441] hover:bg-[#D29441]/10 rounded"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restore Official OHB Branding &amp; Clear Custom Assets</span>
              </button>
            </div>

            <div
              className="border border-slate-200 overflow-hidden"
              style={{
                backgroundColor: draft.dashboardBg,
                borderRadius: `${draft.borderRadiusPx}px`,
              }}
            >
              <div
                className="px-4 py-3 border-b flex items-center justify-between"
                style={{ backgroundColor: draft.headerBg, borderColor: draft.cardBorderColor }}
              >
                <div className="flex items-center gap-2.5">
                  <img
                    src={getLogoUrl('sidebar_logo')}
                    alt="Preview Logo"
                    onError={(e) => {
                      if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                        e.currentTarget.src = '/assets/ohb-logo.svg';
                      }
                    }}
                    style={{ maxHeight: `${Math.min(40, draft.logoMaxHeightPx)}px` }}
                    className="w-auto object-contain"
                  />
                  <div>
                    <div className="text-xs font-bold" style={{ color: draft.secondaryColor }}>
                      {draft.systemName}
                    </div>
                    <div className="text-[11px]" style={{ color: draft.textSecondary }}>
                      {draft.organizationName}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="px-3 py-1 text-xs font-bold"
                  style={{
                    backgroundColor: draft.buttonBg,
                    color: draft.buttonTextColor,
                    borderRadius: `${Math.min(draft.borderRadiusPx, 8)}px`,
                  }}
                >
                  Primary Action
                </button>
              </div>

              <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div
                  className="p-3 border"
                  style={{
                    backgroundColor: draft.cardBg,
                    borderColor: draft.cardBorderColor,
                    borderRadius: `${draft.borderRadiusPx}px`,
                  }}
                >
                  <div className="text-[11px]" style={{ color: draft.textSecondary }}>Primary Coverage</div>
                  <div className="text-lg font-bold tabular-nums mt-1" style={{ color: draft.primaryColor }}>96.4%</div>
                </div>
                <div
                  className="p-3 border"
                  style={{
                    backgroundColor: draft.cardBg,
                    borderColor: draft.cardBorderColor,
                    borderRadius: `${draft.borderRadiusPx}px`,
                  }}
                >
                  <div className="text-[11px]" style={{ color: draft.textSecondary }}>Campaign Title</div>
                  <div className="text-sm font-bold mt-1" style={{ color: draft.textPrimary }}>{draft.fullName}</div>
                </div>
                <div
                  className="p-3 border"
                  style={{
                    backgroundColor: draft.cardBg,
                    borderColor: draft.cardBorderColor,
                    borderRadius: `${draft.borderRadiusPx}px`,
                  }}
                >
                  <div className="text-[11px]" style={{ color: draft.textSecondary }}>Alert Accent</div>
                  <div className="text-sm font-bold mt-1" style={{ color: draft.accentColor }}>Monitoring Active</div>
                </div>
              </div>

              {draft.showFooterBranding && (
                <div
                  className="px-4 py-2 border-t text-[11px] flex items-center justify-between"
                  style={{
                    backgroundColor: draft.footerBg,
                    borderColor: draft.cardBorderColor,
                    color: draft.footerTextColor,
                  }}
                >
                  <span>{draft.footerText}</span>
                  <span>{draft.copyrightText}</span>
                </div>
              )}
            </div>
          </div>

          {/* Revision History */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-slate-900">
              Branding Change &amp; Asset Audit History
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3">Revision</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3">Administrator</th>
                    <th className="py-2 px-3">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 px-3 text-slate-500">No branding revisions logged yet.</td>
                    </tr>
                  ) : (
                    history.map((h) => (
                      <tr key={h.id}>
                        <td className="py-2 px-3 font-mono">#{h.id}</td>
                        <td className="py-2 px-3 font-bold text-[#485EA9]">{h.action}</td>
                        <td className="py-2 px-3">{h.actor_username}</td>
                        <td className="py-2 px-3 font-mono text-slate-500">{new Date(h.created_at).toLocaleString()}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {showPreloaderPreview && (
        <PolioPreloader
          isPreview
          previewPreloader={preloaderDraft}
          previewBranding={draft}
          onClosePreview={() => setShowPreloaderPreview(false)}
        />
      )}
    </div>
  );
}
