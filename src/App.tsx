import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarDays,
  ClipboardList,
  Database,
  FileSpreadsheet,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Monitor,
  Network,
  Palette,
  Settings,
  Shield,
  ShieldAlert,
  Syringe,
  TrendingUp,
  Users,
  UserCheck,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { BrandingProvider, useBranding } from './context/BrandingContext.tsx';
import { PolioPreloader } from './components/PolioPreloader.tsx';
import { LANGUAGE_LABELS, type LanguageCode } from './i18n/translations.ts';
import { apiRequest } from './lib/api.ts';
import { ActivateAccountPage } from './pages/ActivateAccountPage.tsx';
import { AdminStructuresPage } from './pages/AdminStructuresPage.tsx';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { AuditAndNotificationsPage } from './pages/AuditAndNotificationsPage.tsx';
import { BrandingSettingsPage } from './pages/BrandingSettingsPage.tsx';
import { CampaignSettingsPage } from './pages/CampaignSettingsPage.tsx';
import { CommandRoomPage } from './pages/CommandRoomPage.tsx';
import { DailyReportsPage } from './pages/DailyReportsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { EarlyWarningsPage } from './pages/EarlyWarningsPage.tsx';
import { ExcelSyncPage } from './pages/ExcelSyncPage.tsx';
import { GisMapPage } from './pages/GisMapPage.tsx';
import { ImportExportPage } from './pages/ImportExportPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SecurityAreasPage } from './pages/SecurityAreasPage.tsx';
import { SmtpSettingsPage } from './pages/SmtpSettingsPage.tsx';
import { SurveillancePage } from './pages/SurveillancePage.tsx';
import { SystemAdminPage } from './pages/SystemAdminPage.tsx';
import { TeamsAndSocMobPage } from './pages/TeamsAndSocMobPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';
import { VaccinesPage } from './pages/VaccinesPage.tsx';
import { ZeroDosePage } from './pages/ZeroDosePage.tsx';
import type { AppSection, Campaign, CampaignYear, RegionItem, WoredaItem, ZoneItem } from './types/pcms.ts';

function WorkspaceShell() {
  const { user, loading, logout, language, setLanguage, t, hasPermission, canViewSetting } = useAuth();
  const {
    branding,
    preloader,
    loading: brandingLoading,
    assets,
    refreshBranding,
    getLogoUrl,
  } = useBranding();
  const [preloaderCompleted, setPreloaderCompleted] = useState(false);
  const [brandingReadyTimeout, setBrandingReadyTimeout] = useState(false);
  const [section, setSection] = useState<AppSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setBrandingReadyTimeout(true), 1000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!loading && user) {
      setPreloaderCompleted(true);
    }
  }, [loading, user]);

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignYears, setCampaignYears] = useState<CampaignYear[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<number>(1);
  const [regions, setRegions] = useState<RegionItem[]>([]);
  const [zones, setZones] = useState<ZoneItem[]>([]);
  const [woredas, setWoredas] = useState<WoredaItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const campaignInitializedRef = useRef(false);

  useEffect(() => {
    campaignInitializedRef.current = false;
  }, [user?.id]);

  const loadMasterContext = useCallback(async () => {
    if (!user?.id) return;
    const [cRes, rRes, zRes, wRes, nRes] = await Promise.all([
      apiRequest<{
        campaigns: Campaign[];
        years?: CampaignYear[];
        defaultCampaignId?: number | null;
      }>('/campaigns'),
      apiRequest<{ regions: RegionItem[] }>('/geography/regions'),
      apiRequest<{ zones: ZoneItem[] }>('/geography/zones'),
      apiRequest<{ woredas: WoredaItem[] }>('/geography/woredas'),
      apiRequest<{ notifications: Array<{ is_read: number }> }>('/admin/notifications'),
    ]);
    const normalizedCampaigns = (cRes.campaigns || []).map((c) => ({
      ...c,
      id: Number(c.id),
      campaign_year: Number(c.campaign_year),
      round_number: Number(c.round_number),
    }));
    setCampaigns(normalizedCampaigns);
    if (cRes.years) {
      setCampaignYears(
        cRes.years.map((y) => ({
          ...y,
          id: Number(y.id),
          year: Number(y.year),
          rounds: (y.rounds || []).map((r) => ({
            ...r,
            campaign_id: Number(r.campaign_id),
            round_number: Number(r.round_number),
          })),
        }))
      );
    }
    if (normalizedCampaigns.length > 0) {
      const canManageGlobal = hasPermission('campaign:manage') || user.roleCode === 'SUPER_ADMIN';
      let storedLocalId: number | null = null;
      try {
        const raw = window.localStorage.getItem('ohb_selected_campaign_id');
        if (raw && /^\d+$/.test(raw)) storedLocalId = Number(raw);
      } catch {
        // ignore storage restrictions
      }
      const serverDefaultId = cRes.defaultCampaignId ? Number(cRes.defaultCampaignId) : null;

      setSelectedCampaignId((prev) => {
        if (!campaignInitializedRef.current) {
          campaignInitializedRef.current = true;
          if (!canManageGlobal && storedLocalId && normalizedCampaigns.some((c) => c.id === storedLocalId)) {
            return storedLocalId;
          }
          if (serverDefaultId && normalizedCampaigns.some((c) => c.id === serverDefaultId)) {
            return serverDefaultId;
          }
          if (storedLocalId && normalizedCampaigns.some((c) => c.id === storedLocalId)) {
            return storedLocalId;
          }
          return normalizedCampaigns[0].id;
        }
        const prevNum = Number(prev);
        if (normalizedCampaigns.some((c) => c.id === prevNum)) return prevNum;
        if (serverDefaultId && normalizedCampaigns.some((c) => c.id === serverDefaultId)) {
          return serverDefaultId;
        }
        return normalizedCampaigns[0].id;
      });
    }
    setRegions(rRes.regions);
    setZones(zRes.zones);
    setWoredas(wRes.woredas);
    setUnreadCount(nRes.notifications.filter((n) => !n.is_read).length);
  }, [hasPermission, user?.id, user?.roleCode]);

  useEffect(() => {
    loadMasterContext();
  }, [loadMasterContext]);

  const persistActiveCampaign = useCallback(
    async (campaignId: number) => {
      const targetId = Number(campaignId);
      if (!Number.isFinite(targetId) || targetId <= 0) return;
      campaignInitializedRef.current = true;
      setSelectedCampaignId(targetId);
      try {
        window.localStorage.setItem('ohb_selected_campaign_id', String(targetId));
      } catch {
        // ignore storage restrictions
      }
      if (hasPermission('campaign:manage') || user?.roleCode === 'SUPER_ADMIN') {
        try {
          await apiRequest('/campaigns/active-selection', {
            method: 'PUT',
            body: JSON.stringify({ campaignId: targetId }),
          });
          setCampaigns((current) => {
            const picked = current.find((c) => Number(c.id) === targetId);
            if (picked) {
              setCampaignYears((prev) =>
                prev.map((yr) => ({ ...yr, is_default: Number(yr.year) === Number(picked.campaign_year) }))
              );
            }
            return current;
          });
        } catch {
          // Non-blocking if user lacks global persistence rights
        }
      }
    },
    [hasPermission, user?.roleCode]
  );

  const isActivationRoute =
    typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/activate-account';

  if (isActivationRoute) {
    return <ActivateAccountPage />;
  }

  const brandingReady = !brandingLoading || brandingReadyTimeout;

  if (loading || (!user && !brandingReady && !preloaderCompleted)) {
    return (
      <div
        className="min-h-screen flex items-center justify-center text-sm"
        style={{ backgroundColor: branding.dashboardBg, color: branding.textSecondary }}
      >
        {t('loading')}
      </div>
    );
  }

  if (!user) {
    const shouldShowPreloader = !preloaderCompleted && preloader.enabled;
    return (
      <>
        <div aria-hidden={shouldShowPreloader}>
          <LoginPage />
        </div>
        {shouldShowPreloader && (
          <PolioPreloader onComplete={() => setPreloaderCompleted(true)} />
        )}
      </>
    );
  }

  const activeCampaign = campaigns.find((c) => Number(c.id) === Number(selectedCampaignId)) || campaigns[0] || null;
  const selectedYear = activeCampaign?.campaign_year ?? campaignYears[0]?.year ?? new Date().getFullYear();
  const availableYears =
    campaignYears.length > 0
      ? campaignYears
      : Array.from(new Set(campaigns.map((c) => c.campaign_year)))
          .sort((a, b) => b - a)
          .map((yr) => ({
            id: yr,
            year: yr,
            name: `${yr}`,
            status: 'ACTIVE' as const,
            is_active: true,
            is_default: false,
            rounds: [],
          }));
  const roundsForSelectedYear = campaigns
    .filter((c) => Number(c.campaign_year) === Number(selectedYear))
    .sort((a, b) => Number(a.round_number) - Number(b.round_number));

  function handleYearChange(newYear: number) {
    const yearCampaigns = campaigns
      .filter((c) => Number(c.campaign_year) === Number(newYear))
      .sort((a, b) => Number(a.round_number) - Number(b.round_number));
    if (yearCampaigns.length === 0) return;
    const sameRound = activeCampaign
      ? yearCampaigns.find((c) => Number(c.round_number) === Number(activeCampaign.round_number))
      : undefined;
    const firstActive = yearCampaigns.find((c) => c.status === 'ACTIVE') || yearCampaigns[0];
    void persistActiveCampaign((sameRound || firstActive).id);
  }

  function handleRoundChange(campaignId: number) {
    void persistActiveCampaign(campaignId);
  }

  const isSuperAdmin = user.roleCode === 'SUPER_ADMIN';

  const allNavItems: Array<{
    id: AppSection;
    label: string;
    icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
    visible: boolean;
  }> = [
    { id: 'dashboard', label: t('dashboard'), icon: BarChart3, visible: true },
    { id: 'analytics', label: t('analytics'), icon: TrendingUp, visible: true },
    { id: 'commandRoom', label: t('commandRoom'), icon: Monitor, visible: true },
    { id: 'earlyWarnings', label: t('earlyWarnings'), icon: AlertTriangle, visible: hasPermission('alert:read') && canViewSetting('earlyWarnings') },
    { id: 'gisMap', label: t('gisMap'), icon: MapPin, visible: true },
    { id: 'dailyReports', label: t('dailyReports'), icon: ClipboardList, visible: hasPermission('daily_report:read') && canViewSetting('dailyReports') },
    { id: 'vaccines', label: t('vaccines'), icon: Syringe, visible: hasPermission('vaccine:read') && canViewSetting('vaccines') },
    { id: 'securityAreas', label: t('securityAreas'), icon: ShieldAlert, visible: hasPermission('security_area:read') && canViewSetting('securityAreas') },
    { id: 'surveillance', label: t('surveillance'), icon: Activity, visible: hasPermission('surveillance:read') && canViewSetting('surveillance') },
    { id: 'zeroDose', label: t('zeroDose'), icon: UserCheck, visible: hasPermission('zero_dose:read') && canViewSetting('zeroDose') },
    { id: 'teamsAndSocMob', label: t('teamsAndSocMob'), icon: Users, visible: (hasPermission('teams:read') || hasPermission('socmob:read')) && canViewSetting('teamsAndSocMob') },
    { id: 'importExport', label: t('importExport'), icon: FileSpreadsheet, visible: hasPermission('import_export:read') && canViewSetting('importExport') },
    { id: 'excelSync', label: t('excelSync'), icon: Database, visible: isSuperAdmin },
    { id: 'users', label: t('users'), icon: Users, visible: hasPermission('user:read') && canViewSetting('users') },
    { id: 'campaignSettings', label: t('campaignSettings'), icon: Settings, visible: hasPermission('campaign:read') && canViewSetting('campaignSettings') },
    { id: 'emailSettings', label: t('emailSettings'), icon: Mail, visible: isSuperAdmin },
    { id: 'brandingSettings', label: t('brandingSettings'), icon: Palette, visible: isSuperAdmin },
    { id: 'adminStructures', label: t('adminStructures'), icon: Network, visible: isSuperAdmin },
    { id: 'systemAdmin', label: t('systemAdmin'), icon: Shield, visible: isSuperAdmin },
    { id: 'auditNotifications', label: t('auditNotifications'), icon: Bell, visible: canViewSetting('auditNotifications') },
  ];
  const navItems = allNavItems.filter((item) => item.visible);

  const activeNavMeta = allNavItems.find((n) => n.id === section);
  const sectionAllowed = activeNavMeta ? activeNavMeta.visible : false;
  const activeLabel = activeNavMeta?.label || t('dashboard');

  if (section === 'commandRoom') {
    return (
      <div className="min-h-screen bg-slate-950 p-2 lg:p-4">
        <CommandRoomPage campaign={activeCampaign} onExit={() => setSection('dashboard')} />
      </div>
    );
  }

  const isRoundDeactivated = activeCampaign && activeCampaign.round_is_active === false;

  return (
    <div
      className="min-h-screen flex flex-col lg:flex-row"
      style={{ backgroundColor: branding.dashboardBg, color: branding.textPrimary }}
    >
      {/* Sidebar (Desktop fixed 256px, Mobile drawer) */}
      <aside
        className={`${
          mobileMenuOpen ? 'fixed inset-y-0 left-0 z-40 flex' : 'hidden'
        } lg:flex lg:w-64 lg:shrink-0 flex-col border-r`}
        style={{ backgroundColor: branding.sidebarBg, borderColor: branding.cardBorderColor }}
      >
        <div
          className="h-16 px-4 flex items-center justify-between border-b"
          style={{ backgroundColor: branding.sidebarBg, borderColor: branding.cardBorderColor }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={getLogoUrl('sidebar_logo')}
              alt={`${branding.organizationName} Logo`}
              onError={(e) => {
                if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                  e.currentTarget.src = '/assets/ohb-logo.svg';
                }
              }}
              style={{ maxHeight: `${Math.min(44, branding.logoMaxHeightPx)}px` }}
              className="w-auto max-w-[44px] object-contain shrink-0"
            />
            <div className="min-w-0">
              <div
                className="font-display font-bold text-sm tracking-tight truncate"
                style={{ color: branding.secondaryColor }}
              >
                {branding.systemName || t('appName')}
              </div>
              <div className="text-[11px] truncate" style={{ color: branding.textSecondary }}>
                {branding.organizationName}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-500 hover:text-[#485EA9]"
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 text-xs rounded-md transition-colors text-left ${
                  active ? 'font-bold shadow-xs' : 'hover:bg-[#F5F7FA] font-medium'
                }`}
                style={
                  active
                    ? { backgroundColor: branding.secondaryColor, color: branding.buttonTextColor }
                    : { color: branding.textPrimary }
                }
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon
                    className="h-4 w-4 shrink-0"
                    style={{ color: active ? branding.buttonTextColor : branding.primaryColor }}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'auditNotifications' && unreadCount > 0 && (
                  <span
                    className="font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded font-bold"
                    style={
                      active
                        ? { backgroundColor: 'rgba(255,255,255,0.2)', color: branding.buttonTextColor }
                        : { backgroundColor: `${branding.accentColor}24`, color: branding.accentColor }
                    }
                  >
                    {unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div
          className="p-4 border-t text-xs space-y-2"
          style={{ borderColor: branding.cardBorderColor, backgroundColor: `${branding.dashboardBg}99` }}
        >
          <div className="font-bold truncate" style={{ color: branding.textPrimary }}>{user.fullName}</div>
          <div className="truncate" style={{ color: branding.textSecondary }}>{user.roleName}</div>
          {user.isReadOnly && (
            <div className="inline-flex items-center gap-1 font-medium" style={{ color: branding.accentColor }}>
              <Lock className="h-3 w-3" />
              <span>{t('readOnlyBanner')}</span>
            </div>
          )}
          <button
            type="button"
            onClick={logout}
            className="w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white rounded text-slate-700 hover:border-[#485EA9] hover:text-[#485EA9] font-medium transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{t('signOut')}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header
          className="border-b px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: branding.headerBg, borderColor: branding.cardBorderColor }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-[#485EA9] border border-slate-200 rounded"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <img
              src={getLogoUrl('mobile_logo')}
              alt={`${branding.organizationName} Logo`}
              onError={(e) => {
                if (!e.currentTarget.src.endsWith('/assets/ohb-logo.svg')) {
                  e.currentTarget.src = '/assets/ohb-logo.svg';
                }
              }}
              className="lg:hidden h-8 w-8 object-contain shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs truncate" style={{ color: branding.textSecondary }}>
                <span>{branding.organizationName}</span>
                <span className="mx-1.5">/</span>
                <span className="font-bold" style={{ color: branding.secondaryColor }}>{activeLabel}</span>
              </div>
              {activeCampaign && (
                <div className="text-[11px] text-slate-600 flex items-center gap-2 mt-0.5 truncate tabular-nums">
                  <CalendarDays className="h-3 w-3 shrink-0" style={{ color: branding.primaryColor }} />
                  <span className="font-bold text-slate-800">
                    {activeCampaign.campaign_year} · {activeCampaign.round_label || `Round ${activeCampaign.round_number}`}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span>
                    {activeCampaign.start_date} to {activeCampaign.end_date}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span
                    className="font-bold"
                    style={{ color: isRoundDeactivated ? branding.accentColor : branding.primaryColor }}
                  >
                    {isRoundDeactivated ? 'INACTIVE' : activeCampaign.status}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {availableYears.length > 0 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span className="font-medium whitespace-nowrap">{t('campaignYear')}:</span>
                <select
                  value={selectedYear}
                  onChange={(e) => handleYearChange(Number(e.target.value))}
                  aria-label="Select campaign year"
                  className="px-2.5 py-1.5 text-xs font-bold border border-slate-300 rounded bg-white hover:border-[#3A99CF] focus:outline-none tabular-nums"
                  style={{ color: branding.secondaryColor }}
                >
                  {availableYears.map((y) => (
                    <option key={y.year} value={y.year}>
                      {y.year}
                      {y.is_default ? ' (Default)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {roundsForSelectedYear.length > 0 && (
              <div className="inline-flex items-center gap-1.5 text-xs text-slate-600 flex-wrap">
                <span className="font-medium whitespace-nowrap">{t('campaignRound')}:</span>
                <div
                  role="group"
                  aria-label="Select campaign round"
                  className="inline-flex flex-wrap border border-slate-300 rounded overflow-hidden bg-white shadow-xs"
                >
                  {roundsForSelectedYear.map((c) => {
                    const isSelected = Number(activeCampaign?.id) === Number(c.id);
                    const inactive = c.round_is_active === false;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleRoundChange(Number(c.id))}
                        className={`px-2.5 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3A99CF] focus-visible:ring-inset cursor-pointer border-r last:border-r-0 border-slate-200 ${
                          isSelected
                            ? 'text-white shadow-inner'
                            : 'bg-white text-slate-700 hover:bg-[#F5F7FA] hover:text-[#485EA9]'
                        }`}
                        style={
                          isSelected
                            ? { backgroundColor: branding.secondaryColor, color: branding.buttonTextColor }
                            : undefined
                        }
                        title={`${c.campaign_year} ${c.round_label || `Round ${c.round_number}`} (${inactive ? 'Inactive' : c.status})`}
                      >
                        <span>{c.round_label || `Round ${c.round_number}`}</span>
                        {inactive && <span className="ml-1 text-[10px] opacity-80">(Inactive)</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as LanguageCode)}
              aria-label="Select language"
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-700 hover:border-[#3A99CF] focus:outline-none"
            >
              {(['en', 'om', 'am'] as LanguageCode[]).map((code) => (
                <option key={code} value={code}>
                  {LANGUAGE_LABELS[code]}
                </option>
              ))}
            </select>
          </div>
        </header>

        {isRoundDeactivated && (
          <div className="bg-[#D29441]/10 border-b border-[#D29441]/40 px-4 lg:px-6 py-2 text-xs text-slate-900 flex items-center justify-between gap-2">
            <span>
              <strong className="text-[#D29441]">Inactive Round Selected:</strong>{' '}
              {activeCampaign?.campaign_year} {activeCampaign?.round_label || `Round ${activeCampaign?.round_number}`} is currently deactivated. Historical records remain preserved for review.
            </span>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {!sectionAllowed ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 text-sm text-slate-700">
                <ShieldAlert className="h-5 w-5 text-[#D29441]" />
                <span>403 Restricted: This section is disabled or hidden for your current role.</span>
              </div>
              <button
                type="button"
                onClick={() => setSection('dashboard')}
                className="px-3 py-1.5 text-xs font-bold bg-[#485EA9] text-white rounded"
              >
                Return to Dashboard
              </button>
            </div>
          ) : (
            <>
              {section === 'dashboard' && (
                <DashboardPage
                  campaign={activeCampaign}
                  rounds={roundsForSelectedYear}
                  onSelectCampaign={handleRoundChange}
                  regions={regions}
                  zones={zones}
                  woredas={woredas}
                  onOpenCommandRoom={() => setSection('commandRoom')}
                />
              )}
              {section === 'analytics' && (
                <AnalyticsPage
                  campaign={activeCampaign}
                  rounds={roundsForSelectedYear}
                  onSelectCampaign={handleRoundChange}
                  regions={regions}
                  zones={zones}
                />
              )}
              {section === 'earlyWarnings' && <EarlyWarningsPage campaign={activeCampaign} />}
              {section === 'gisMap' && <GisMapPage campaign={activeCampaign} zones={zones} />}
              {section === 'dailyReports' && <DailyReportsPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
              {section === 'vaccines' && <VaccinesPage campaign={activeCampaign} woredas={woredas} />}
              {section === 'securityAreas' && <SecurityAreasPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
              {section === 'surveillance' && <SurveillancePage campaign={activeCampaign} woredas={woredas} />}
              {section === 'zeroDose' && <ZeroDosePage campaign={activeCampaign} woredas={woredas} />}
              {section === 'teamsAndSocMob' && <TeamsAndSocMobPage campaign={activeCampaign} woredas={woredas} />}
              {section === 'importExport' && <ImportExportPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
              {section === 'excelSync' && (
                <ExcelSyncPage campaign={activeCampaign} campaigns={campaigns} onDataSynced={loadMasterContext} />
              )}
              {section === 'users' && <UsersPage zones={zones} woredas={woredas} />}
              {section === 'campaignSettings' && (
                <CampaignSettingsPage
                  campaign={activeCampaign}
                  campaigns={campaigns}
                  campaignYears={campaignYears}
                  onCampaignsChanged={loadMasterContext}
                  onSelectCampaign={(cid) => void persistActiveCampaign(cid)}
                />
              )}
              {section === 'emailSettings' && <SmtpSettingsPage campaign={activeCampaign} />}
              {section === 'brandingSettings' && <BrandingSettingsPage />}
              {section === 'adminStructures' && <AdminStructuresPage />}
              {section === 'systemAdmin' && (
                <SystemAdminPage campaigns={campaigns} onDataChanged={loadMasterContext} />
              )}
              {section === 'auditNotifications' && <AuditAndNotificationsPage />}
            </>
          )}
        </main>

        {branding.showFooterBranding && (
          <footer
            className="border-t px-4 lg:px-6 py-3 text-xs flex flex-wrap items-center justify-between gap-2 shrink-0"
            style={{
              backgroundColor: branding.footerBg,
              borderColor: branding.cardBorderColor,
              color: branding.footerTextColor,
            }}
          >
            <div className="flex items-center gap-2">
              {assets.footer_logo?.url && (
                <img
                  src={assets.footer_logo.url}
                  alt={`${branding.organizationName} Footer Emblem`}
                  className="h-5 w-auto object-contain"
                />
              )}
              <span>{branding.footerText || t('ohbFooter')}</span>
            </div>
            {(branding.contactInfo || branding.copyrightText) && (
              <div className="flex items-center gap-3 text-[11px]">
                {branding.contactInfo && <span>{branding.contactInfo}</span>}
                {branding.copyrightText && <span>{branding.copyrightText}</span>}
              </div>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrandingProvider>
        <WorkspaceShell />
      </BrandingProvider>
    </AuthProvider>
  );
}
