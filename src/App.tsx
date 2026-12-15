import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarDays,
  ClipboardList,
  FileSpreadsheet,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Monitor,
  Settings,
  ShieldAlert,
  Syringe,
  TrendingUp,
  Users,
  UserCheck,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { LANGUAGE_LABELS, type LanguageCode } from './i18n/translations.ts';
import { apiRequest } from './lib/api.ts';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { AuditAndNotificationsPage } from './pages/AuditAndNotificationsPage.tsx';
import { CampaignSettingsPage } from './pages/CampaignSettingsPage.tsx';
import { CommandRoomPage } from './pages/CommandRoomPage.tsx';
import { DailyReportsPage } from './pages/DailyReportsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { EarlyWarningsPage } from './pages/EarlyWarningsPage.tsx';
import { GisMapPage } from './pages/GisMapPage.tsx';
import { ImportExportPage } from './pages/ImportExportPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SecurityAreasPage } from './pages/SecurityAreasPage.tsx';
import { SmtpSettingsPage } from './pages/SmtpSettingsPage.tsx';
import { SurveillancePage } from './pages/SurveillancePage.tsx';
import { TeamsAndSocMobPage } from './pages/TeamsAndSocMobPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';
import { VaccinesPage } from './pages/VaccinesPage.tsx';
import { ZeroDosePage } from './pages/ZeroDosePage.tsx';
import type { AppSection, Campaign, CampaignYear, RegionItem, WoredaItem, ZoneItem } from './types/pcms.ts';

function WorkspaceShell() {
  const { user, loading, logout, language, setLanguage, t, hasPermission } = useAuth();
  const [section, setSection] = useState<AppSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignYears, setCampaignYears] = useState<CampaignYear[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<number>(1);
  const [regions, setRegions] = useState<RegionItem[]>([]);
  const [zones, setZones] = useState<ZoneItem[]>([]);
  const [woredas, setWoredas] = useState<WoredaItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const loadMasterContext = useCallback(async () => {
    if (!user) return;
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
    setCampaigns(cRes.campaigns);
    if (cRes.years) {
      setCampaignYears(cRes.years);
    }
    if (cRes.campaigns.length > 0) {
      setSelectedCampaignId((prev) => {
        if (cRes.campaigns.some((c) => c.id === prev)) return prev;
        if (cRes.defaultCampaignId && cRes.campaigns.some((c) => c.id === cRes.defaultCampaignId)) {
          return cRes.defaultCampaignId;
        }
        return cRes.campaigns[0].id;
      });
    }
    setRegions(rRes.regions);
    setZones(zRes.zones);
    setWoredas(wRes.woredas);
    setUnreadCount(nRes.notifications.filter((n) => !n.is_read).length);
  }, [user]);

  useEffect(() => {
    loadMasterContext();
  }, [loadMasterContext]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center text-sm text-slate-600">
        {t('loading')}
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  const activeCampaign = campaigns.find((c) => c.id === selectedCampaignId) || campaigns[0] || null;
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
    .filter((c) => c.campaign_year === selectedYear)
    .sort((a, b) => a.round_number - b.round_number);

  function handleYearChange(newYear: number) {
    const yearCampaigns = campaigns
      .filter((c) => c.campaign_year === newYear)
      .sort((a, b) => a.round_number - b.round_number);
    if (yearCampaigns.length === 0) return;
    const sameRound = activeCampaign
      ? yearCampaigns.find((c) => c.round_number === activeCampaign.round_number)
      : undefined;
    const firstActive = yearCampaigns.find((c) => c.status === 'ACTIVE') || yearCampaigns[0];
    setSelectedCampaignId((sameRound || firstActive).id);
  }

  function handleRoundChange(campaignId: number) {
    setSelectedCampaignId(campaignId);
  }

  const allNavItems: Array<{
    id: AppSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
  }> = [
    { id: 'dashboard', label: t('dashboard'), icon: BarChart3, visible: true },
    { id: 'analytics', label: t('analytics'), icon: TrendingUp, visible: true },
    { id: 'commandRoom', label: t('commandRoom'), icon: Monitor, visible: true },
    { id: 'earlyWarnings', label: t('earlyWarnings'), icon: AlertTriangle, visible: hasPermission('alert:read') },
    { id: 'gisMap', label: t('gisMap'), icon: MapPin, visible: true },
    { id: 'dailyReports', label: t('dailyReports'), icon: ClipboardList, visible: hasPermission('daily_report:read') },
    { id: 'vaccines', label: t('vaccines'), icon: Syringe, visible: hasPermission('vaccine:read') },
    { id: 'securityAreas', label: t('securityAreas'), icon: ShieldAlert, visible: hasPermission('security_area:read') },
    { id: 'surveillance', label: t('surveillance'), icon: Activity, visible: hasPermission('surveillance:read') },
    { id: 'zeroDose', label: t('zeroDose'), icon: UserCheck, visible: hasPermission('zero_dose:read') },
    { id: 'teamsAndSocMob', label: t('teamsAndSocMob'), icon: Users, visible: hasPermission('teams:read') || hasPermission('socmob:read') },
    { id: 'importExport', label: t('importExport'), icon: FileSpreadsheet, visible: hasPermission('import_export:read') },
    { id: 'users', label: t('users'), icon: Users, visible: hasPermission('user:read') },
    { id: 'campaignSettings', label: t('campaignSettings'), icon: Settings, visible: hasPermission('campaign:read') },
    { id: 'emailSettings', label: t('emailSettings'), icon: Mail, visible: user.roleCode === 'SUPER_ADMIN' },
    { id: 'auditNotifications', label: t('auditNotifications'), icon: Bell, visible: true },
  ];
  const navItems = allNavItems.filter((item) => item.visible);

  const activeLabel = navItems.find((n) => n.id === section)?.label || t('dashboard');

  if (section === 'commandRoom') {
    return (
      <div className="min-h-screen bg-slate-950 p-2 lg:p-4">
        <CommandRoomPage campaign={activeCampaign} onExit={() => setSection('dashboard')} />
      </div>
    );
  }

  const isRoundDeactivated = activeCampaign && activeCampaign.round_is_active === false;

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex flex-col lg:flex-row">
      {/* Sidebar (Desktop fixed 256px, Mobile drawer) */}
      <aside
        className={`${
          mobileMenuOpen ? 'fixed inset-y-0 left-0 z-40 flex' : 'hidden'
        } lg:flex lg:w-64 lg:shrink-0 flex-col bg-white border-r border-slate-200`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 bg-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/assets/ohb-logo.svg"
              alt="Oromia Health Bureau Logo"
              className="h-9 w-9 object-contain shrink-0"
            />
            <div className="min-w-0">
              <div className="font-display font-bold text-sm text-[#485EA9] tracking-tight truncate">
                {t('appName')}
              </div>
              <div className="text-[11px] text-slate-500 truncate">Oromia Health Bureau</div>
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
                  active
                    ? 'bg-[#485EA9] text-white font-bold shadow-xs'
                    : 'text-slate-700 hover:bg-[#F5F7FA] hover:text-[#485EA9] font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-[#3A99CF]'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'auditNotifications' && unreadCount > 0 && (
                  <span
                    className={`font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded ${
                      active ? 'bg-white/20 text-white' : 'bg-[#D29441]/15 text-[#D29441] font-bold'
                    }`}
                  >
                    {unreadCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 text-xs space-y-2 bg-[#F5F7FA]/60">
          <div className="font-bold text-slate-900 truncate">{user.fullName}</div>
          <div className="text-slate-600 truncate">{user.roleName}</div>
          {user.isReadOnly && (
            <div className="inline-flex items-center gap-1 text-[#D29441] font-medium">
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
        <header className="bg-white border-b border-slate-200 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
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
              src="/assets/ohb-logo.svg"
              alt="Oromia Health Bureau Logo"
              className="lg:hidden h-8 w-8 object-contain shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs text-slate-500 truncate">
                <span>Oromia Health Bureau</span>
                <span className="mx-1.5">/</span>
                <span className="font-bold text-[#485EA9]">{activeLabel}</span>
              </div>
              {activeCampaign && (
                <div className="text-[11px] text-slate-600 flex items-center gap-2 mt-0.5 truncate tabular-nums">
                  <CalendarDays className="h-3 w-3 text-[#3A99CF] shrink-0" />
                  <span className="font-bold text-slate-800">
                    {activeCampaign.campaign_year} · {activeCampaign.round_label || `Round ${activeCampaign.round_number}`}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span>
                    {activeCampaign.start_date} to {activeCampaign.end_date}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span
                    className={`font-bold ${
                      isRoundDeactivated ? 'text-[#D29441]' : 'text-[#3A99CF]'
                    }`}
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
                  className="px-2.5 py-1.5 text-xs font-bold text-[#485EA9] border border-slate-300 rounded bg-white hover:border-[#3A99CF] focus:outline-none focus:border-[#485EA9] tabular-nums"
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
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span className="font-medium whitespace-nowrap">{t('campaignRound')}:</span>
                <select
                  value={activeCampaign?.id ?? roundsForSelectedYear[0].id}
                  onChange={(e) => handleRoundChange(Number(e.target.value))}
                  aria-label="Select campaign round"
                  className="px-2.5 py-1.5 text-xs font-bold text-[#485EA9] border border-slate-300 rounded bg-white hover:border-[#3A99CF] focus:outline-none focus:border-[#485EA9]"
                >
                  {roundsForSelectedYear.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.round_label || `Round ${c.round_number}`} ({c.round_is_active === false ? 'Inactive' : c.status})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as LanguageCode)}
              aria-label="Select language"
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-700 hover:border-[#3A99CF] focus:outline-none focus:border-[#485EA9]"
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
          {section === 'dashboard' && (
            <DashboardPage
              campaign={activeCampaign}
              regions={regions}
              zones={zones}
              woredas={woredas}
              onOpenCommandRoom={() => setSection('commandRoom')}
            />
          )}
          {section === 'analytics' && <AnalyticsPage campaign={activeCampaign} regions={regions} zones={zones} />}
          {section === 'earlyWarnings' && <EarlyWarningsPage campaign={activeCampaign} />}
          {section === 'gisMap' && <GisMapPage campaign={activeCampaign} zones={zones} />}
          {section === 'dailyReports' && <DailyReportsPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
          {section === 'vaccines' && <VaccinesPage campaign={activeCampaign} woredas={woredas} />}
          {section === 'securityAreas' && <SecurityAreasPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
          {section === 'surveillance' && <SurveillancePage campaign={activeCampaign} woredas={woredas} />}
          {section === 'zeroDose' && <ZeroDosePage campaign={activeCampaign} woredas={woredas} />}
          {section === 'teamsAndSocMob' && <TeamsAndSocMobPage campaign={activeCampaign} woredas={woredas} />}
          {section === 'importExport' && <ImportExportPage campaign={activeCampaign} zones={zones} woredas={woredas} />}
          {section === 'users' && <UsersPage zones={zones} woredas={woredas} />}
          {section === 'campaignSettings' && (
            <CampaignSettingsPage
              campaign={activeCampaign}
              campaigns={campaigns}
              campaignYears={campaignYears}
              onCampaignsChanged={loadMasterContext}
              onSelectCampaign={(cid) => setSelectedCampaignId(cid)}
            />
          )}
          {section === 'emailSettings' && <SmtpSettingsPage campaign={activeCampaign} />}
          {section === 'auditNotifications' && <AuditAndNotificationsPage />}
        </main>

        <footer className="bg-white border-t border-slate-200 px-4 lg:px-6 py-3 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <span>{t('ohbFooter')}</span>
          {activeCampaign && (
            <span className="tabular-nums text-slate-500">
              {activeCampaign.campaign_year} · {activeCampaign.round_label || `Round ${activeCampaign.round_number}`} ({activeCampaign.code})
            </span>
          )}
        </footer>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
