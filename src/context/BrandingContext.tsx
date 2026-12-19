import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, resolveApiBase } from '../lib/api.ts';

export type BrandingAssetSlot =
  | 'primary_logo'
  | 'secondary_logo'
  | 'login_logo'
  | 'sidebar_logo'
  | 'footer_logo'
  | 'mobile_logo'
  | 'login_background'
  | 'favicon_ico'
  | 'favicon_png'
  | 'favicon_svg'
  | 'apple_touch_icon';

export interface BrandingSettings {
  systemName: string;
  fullName: string;
  shortName: string;
  organizationName: string;
  tagline: string;
  footerText: string;
  contactInfo: string;
  copyrightText: string;
  loginWelcomeHeading: string;
  loginSubtitle: string;
  loginDescription: string;
  loginFooterText: string;
  loginAnnouncement: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  sidebarBg: string;
  headerBg: string;
  buttonBg: string;
  buttonTextColor: string;
  dashboardBg: string;
  cardBg: string;
  cardBorderColor: string;
  textPrimary: string;
  textSecondary: string;
  footerBg: string;
  footerTextColor: string;
  borderRadiusPx: number;
  headingFont: string;
  bodyFont: string;
  logoMaxHeightPx: number;
  showFooterBranding: boolean;
  headerStyle: string;
  sidebarStyle: string;
  buttonStyle: string;
  cardStyle: string;
  publishedAt: string | null;
  updatedAt: string | null;
}

export interface BrandingAssetInfo {
  slot: BrandingAssetSlot;
  url: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  widthPx: number | null;
  heightPx: number | null;
  checksumSha256: string;
  updatedAt: string;
}

export interface ActiveCampaignSummary {
  campaignId: number | null;
  code: string | null;
  name: string | null;
  campaignYear: number | null;
  roundNumber: number | null;
  roundLabel: string | null;
  status: string | null;
  startDate?: string | null;
  endDate?: string | null;
  source?: string;
}

export type PreloaderAnimationStyle = 'opv_vaccination' | 'child_immunization' | 'community_outreach';
export type PreloaderBgStyle = 'ohb_light' | 'soft_sky' | 'clean_white';
export type PreloaderAnimationSize = 'compact' | 'standard' | 'large';

export interface PreloaderConfig {
  enabled: boolean;
  durationSec: number;
  animationStyle: PreloaderAnimationStyle;
  bgStyle: PreloaderBgStyle;
  animationSize: PreloaderAnimationSize;
  showCampaignInfo: boolean;
  welcomeTitle: string;
  welcomeSubtitle: string;
  vaccinationMessage: string;
  campaignSlogan: string;
  updatedAt: string | null;
}

export const DEFAULT_PRELOADER_CONFIG: PreloaderConfig = {
  enabled: true,
  durationSec: 10,
  animationStyle: 'opv_vaccination',
  bgStyle: 'ohb_light',
  animationSize: 'standard',
  showCampaignInfo: true,
  welcomeTitle: 'OROMIA HEALTH BUREAU',
  welcomeSubtitle: 'Polio Eradication & SIA Operations',
  vaccinationMessage: 'Protecting Every Child Against Polio',
  campaignSlogan: 'Together for a Polio-Free Oromia',
  updatedAt: null,
};

export const DEFAULT_BRANDING: BrandingSettings = {
  systemName: 'OHB-PCMS',
  fullName: 'Oromia Health Bureau · Polio Campaign Management System',
  shortName: 'OHB-PCMS',
  organizationName: 'Oromia Health Bureau',
  tagline: 'Polio Eradication & SIA Operations',
  footerText: 'Oromia Health Bureau · Polio Eradication & SIA Operations',
  contactInfo: '',
  copyrightText: '© Oromia Health Bureau',
  loginWelcomeHeading: 'Sign In to OHB-PCMS',
  loginSubtitle: 'Oromia Health Bureau · Polio Campaign Management System',
  loginDescription:
    'Real-time SIA vaccination monitoring, nOPV2/bOPV cold-chain accountability, AFP/AEFI surveillance, and security-affected settlement tracking.',
  loginFooterText: 'Oromia Health Bureau · Polio Eradication & SIA Operations',
  loginAnnouncement: '',
  primaryColor: '#3A99CF',
  secondaryColor: '#485EA9',
  accentColor: '#D29441',
  sidebarBg: '#FFFFFF',
  headerBg: '#FFFFFF',
  buttonBg: '#485EA9',
  buttonTextColor: '#FFFFFF',
  dashboardBg: '#F5F7FA',
  cardBg: '#FFFFFF',
  cardBorderColor: '#E2E8F0',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  footerBg: '#FFFFFF',
  footerTextColor: '#475569',
  borderRadiusPx: 8,
  headingFont: 'Arial Bold',
  bodyFont: 'Arial Regular',
  logoMaxHeightPx: 40,
  showFooterBranding: true,
  headerStyle: 'light',
  sidebarStyle: 'light',
  buttonStyle: 'solid',
  cardStyle: 'bordered',
  publishedAt: null,
  updatedAt: null,
};

interface BrandingContextValue {
  branding: BrandingSettings;
  savedBranding: BrandingSettings;
  preloader: PreloaderConfig;
  savedPreloader: PreloaderConfig;
  preloaderDefaults: PreloaderConfig;
  assets: Partial<Record<BrandingAssetSlot, BrandingAssetInfo>>;
  activeCampaign: ActiveCampaignSummary | null;
  defaults: BrandingSettings;
  isPreviewing: boolean;
  loading: boolean;
  refreshBranding: () => Promise<void>;
  applyPreview: (draft: BrandingSettings, preloaderDraft?: PreloaderConfig) => void;
  clearPreview: () => void;
  getLogoUrl: (slot: BrandingAssetSlot, fallbackToPrimary?: boolean) => string;
  hasCustomAsset: (slot: BrandingAssetSlot) => boolean;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

function resolveCssFont(fontLabel: string): string {
  if (/system/i.test(fontLabel)) {
    return 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  }
  return 'Arial, "Helvetica Neue", Helvetica, sans-serif';
}

function upsertHeadLink(rel: string, href: string, type?: string) {
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement('link');
    link.rel = rel;
    document.head.appendChild(link);
  }
  link.href = href;
  if (type) {
    link.type = type;
  } else {
    link.removeAttribute('type');
  }
}

function upsertMeta(selector: string, content: string) {
  const el = document.querySelector<HTMLMetaElement>(selector);
  if (el) {
    el.content = content;
  }
}

export function BrandingProvider({ children }: { children: React.ReactNode }) {
  const [savedBranding, setSavedBranding] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [previewDraft, setPreviewDraft] = useState<BrandingSettings | null>(null);
  const [savedPreloader, setSavedPreloader] = useState<PreloaderConfig>(DEFAULT_PRELOADER_CONFIG);
  const [preloaderPreviewDraft, setPreloaderPreviewDraft] = useState<PreloaderConfig | null>(null);
  const [preloaderDefaults, setPreloaderDefaults] = useState<PreloaderConfig>(DEFAULT_PRELOADER_CONFIG);
  const [assets, setAssets] = useState<Partial<Record<BrandingAssetSlot, BrandingAssetInfo>>>({});
  const [activeCampaign, setActiveCampaign] = useState<ActiveCampaignSummary | null>(null);
  const [defaults, setDefaults] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [loading, setLoading] = useState(true);

  const refreshBranding = useCallback(async () => {
    try {
      const data = await apiRequest<{
        settings?: Partial<BrandingSettings>;
        preloader?: Partial<PreloaderConfig>;
        preloaderDefaults?: Partial<PreloaderConfig>;
        assets?: Partial<Record<BrandingAssetSlot, BrandingAssetInfo>>;
        activeCampaign?: ActiveCampaignSummary | null;
        defaults?: Partial<BrandingSettings>;
      }>('/branding/active', { skipAuthRefresh: true });
      if (data.settings) setSavedBranding({ ...DEFAULT_BRANDING, ...data.settings });
      if (data.preloader) setSavedPreloader({ ...DEFAULT_PRELOADER_CONFIG, ...data.preloader });
      if (data.preloaderDefaults) setPreloaderDefaults({ ...DEFAULT_PRELOADER_CONFIG, ...data.preloaderDefaults });
      if (data.assets) setAssets(data.assets);
      setActiveCampaign(data.activeCampaign ?? null);
      if (data.defaults) setDefaults({ ...DEFAULT_BRANDING, ...data.defaults });
    } catch {
      // Keep current/default branding if offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshBranding();
  }, [refreshBranding]);

  const effectiveBranding = previewDraft ?? savedBranding;
  const effectivePreloader = preloaderPreviewDraft ?? savedPreloader;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--brand-primary', effectiveBranding.primaryColor);
    root.style.setProperty('--brand-secondary', effectiveBranding.secondaryColor);
    root.style.setProperty('--brand-accent', effectiveBranding.accentColor);
    root.style.setProperty('--brand-sidebar-bg', effectiveBranding.sidebarBg);
    root.style.setProperty('--brand-header-bg', effectiveBranding.headerBg);
    root.style.setProperty('--brand-btn-bg', effectiveBranding.buttonBg);
    root.style.setProperty('--brand-btn-text', effectiveBranding.buttonTextColor);
    root.style.setProperty('--brand-dashboard-bg', effectiveBranding.dashboardBg);
    root.style.setProperty('--brand-card-bg', effectiveBranding.cardBg);
    root.style.setProperty('--brand-card-border', effectiveBranding.cardBorderColor);
    root.style.setProperty('--brand-text-primary', effectiveBranding.textPrimary);
    root.style.setProperty('--brand-text-secondary', effectiveBranding.textSecondary);
    root.style.setProperty('--brand-footer-bg', effectiveBranding.footerBg);
    root.style.setProperty('--brand-footer-text', effectiveBranding.footerTextColor);
    root.style.setProperty('--brand-radius', `${effectiveBranding.borderRadiusPx}px`);
    root.style.setProperty('--brand-heading-font', resolveCssFont(effectiveBranding.headingFont));
    root.style.setProperty('--brand-body-font', resolveCssFont(effectiveBranding.bodyFont));
    root.style.setProperty('--brand-logo-height', `${effectiveBranding.logoMaxHeightPx}px`);

    const titleText = `${effectiveBranding.systemName} · ${effectiveBranding.organizationName}`;
    document.title = titleText;
    upsertMeta('meta[name="description"]', `${effectiveBranding.fullName} — ${effectiveBranding.tagline}`);
    upsertMeta('meta[property="og:title"]', titleText);
    upsertMeta('meta[property="og:description"]', `${effectiveBranding.fullName} — ${effectiveBranding.tagline}`);

    const iconAsset = assets.favicon_svg || assets.favicon_png || assets.favicon_ico || assets.primary_logo;
    upsertHeadLink('icon', iconAsset?.url || '/assets/ohb-logo.svg', iconAsset?.mimeType || 'image/svg+xml');
    const appleAsset = assets.apple_touch_icon || assets.favicon_png || assets.primary_logo;
    if (appleAsset?.url) {
      upsertHeadLink('apple-touch-icon', appleAsset.url);
    } else {
      upsertHeadLink('apple-touch-icon', '/assets/ohb-logo.svg');
    }
    upsertHeadLink('manifest', `${resolveApiBase()}/branding/manifest.webmanifest`);
  }, [effectiveBranding, assets]);

  const applyPreview = useCallback((draft: BrandingSettings, preloaderDraft?: PreloaderConfig) => {
    setPreviewDraft(draft);
    if (preloaderDraft) {
      setPreloaderPreviewDraft(preloaderDraft);
    }
  }, []);

  const clearPreview = useCallback(() => {
    setPreviewDraft(null);
    setPreloaderPreviewDraft(null);
  }, []);

  const getLogoUrl = useCallback(
    (slot: BrandingAssetSlot, fallbackToPrimary = true): string => {
      const direct = assets[slot];
      if (direct?.url) return direct.url;
      if (fallbackToPrimary && assets.primary_logo?.url) return assets.primary_logo.url;
      return '/assets/ohb-logo.svg';
    },
    [assets]
  );

  const hasCustomAsset = useCallback(
    (slot: BrandingAssetSlot): boolean => Boolean(assets[slot]?.url),
    [assets]
  );

  return (
    <BrandingContext.Provider
      value={{
        branding: effectiveBranding,
        savedBranding,
        preloader: effectivePreloader,
        savedPreloader,
        preloaderDefaults,
        assets,
        activeCampaign,
        defaults,
        isPreviewing: previewDraft !== null || preloaderPreviewDraft !== null,
        loading,
        refreshBranding,
        applyPreview,
        clearPreview,
        getLogoUrl,
        hasCustomAsset,
      }}
    >
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding(): BrandingContextValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) throw new Error('useBranding must be used inside BrandingProvider');
  return ctx;
}
