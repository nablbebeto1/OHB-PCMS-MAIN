import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from '../db/client.ts';

export const BRANDING_ASSET_SLOTS = [
  'primary_logo',
  'secondary_logo',
  'login_logo',
  'sidebar_logo',
  'footer_logo',
  'mobile_logo',
  'login_background',
  'favicon_ico',
  'favicon_png',
  'favicon_svg',
  'apple_touch_icon',
] as const;

export type BrandingAssetSlot = (typeof BRANDING_ASSET_SLOTS)[number];

export interface BrandingConfigPayload {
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

export const OFFICIAL_OHB_BRANDING: BrandingConfigPayload = {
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

export type PreloaderAnimationStyle = 'opv_vaccination' | 'child_immunization' | 'community_outreach';
export type PreloaderBgStyle = 'ohb_light' | 'soft_sky' | 'clean_white';
export type PreloaderAnimationSize = 'compact' | 'standard' | 'large';

export interface PreloaderConfigPayload {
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

export const OFFICIAL_OHB_PRELOADER_CONFIG: PreloaderConfigPayload = {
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

export const CONFIGURABLE_SETTINGS_SECTIONS: Array<{
  key: string;
  label: string;
  category: string;
  description: string;
  defaultHiddenForRoles?: string[];
}> = [
  {
    key: 'campaignSettings',
    label: 'Campaigns, Years, Rounds & Targets',
    category: 'Settings',
    description: 'Campaign years, rounds, doses/vial rules, reporting days, and planned targets',
  },
  {
    key: 'users',
    label: 'Users & Geographical Access',
    category: 'Administration',
    description: 'User directory, role governance, and geographical assignment controls',
  },
  {
    key: 'importExport',
    label: 'Reports, Excel/CSV Import & Export',
    category: 'Reporting',
    description: 'Structured PDF/XLSX/CSV reports and combined workbook ingestion',
  },
  {
    key: 'auditNotifications',
    label: 'Audit Log & Notifications',
    category: 'Governance',
    description: 'System notifications and immutable audit trail viewer',
  },
  {
    key: 'earlyWarnings',
    label: 'Early Warning Alerts',
    category: 'Operations',
    description: 'Automated early warning alerts and coordinator acknowledgements',
  },
  {
    key: 'dailyReports',
    label: 'Daily Reporting',
    category: 'Operations',
    description: 'Daily woreda and settlement reporting workflow',
  },
  {
    key: 'vaccines',
    label: 'Vaccine Management',
    category: 'Operations',
    description: 'nOPV2 & bOPV cold-chain accountability and wastage monitoring',
  },
  {
    key: 'securityAreas',
    label: 'Security-Affected Areas',
    category: 'Operations',
    description: 'Security-affected settlement accessibility and unreached population tracking',
  },
  {
    key: 'surveillance',
    label: 'Surveillance (AFP / AEFI)',
    category: 'Operations',
    description: 'Acute Flaccid Paralysis and AEFI alert registry',
  },
  {
    key: 'zeroDose',
    label: 'Zero-Dose & Under-Vaccinated',
    category: 'Operations',
    description: 'Zero-dose and under-vaccinated child identification and linkage',
  },
  {
    key: 'teamsAndSocMob',
    label: 'Teams & Social Mobilization',
    category: 'Operations',
    description: 'Vaccination team deployment and caregiver outreach metrics',
  },
];

export function getBrandingUploadDir(): string {
  const dir = path.resolve(process.cwd(), process.env.UPLOAD_DIR || './uploads', 'branding');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function resolveSafeBrandingAssetPath(relativePath: string): string | null {
  const baseDir = getBrandingUploadDir();
  const cleanRel = relativePath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(baseDir, path.basename(cleanRel));
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    return null;
  }
  return resolved;
}

export function isValidHexColor(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9A-Fa-f]{6}$/.test(val.trim());
}

export function sanitizeHexColor(val: unknown, fallback: string): string {
  return isValidHexColor(val) ? val.trim().toUpperCase() : fallback;
}

export function sanitizeText(val: unknown, fallback: string, maxLen = 240): string {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

export function sanitizePreloaderConfig(
  raw: unknown,
  fallback: PreloaderConfigPayload = OFFICIAL_OHB_PRELOADER_CONFIG
): PreloaderConfigPayload {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawDuration = Number(input.durationSec ?? fallback.durationSec);
  const durationSec = Number.isFinite(rawDuration)
    ? Math.min(30, Math.max(3, Math.round(rawDuration)))
    : OFFICIAL_OHB_PRELOADER_CONFIG.durationSec;

  const animationStyle: PreloaderAnimationStyle = ['opv_vaccination', 'child_immunization', 'community_outreach'].includes(
    String(input.animationStyle)
  )
    ? (String(input.animationStyle) as PreloaderAnimationStyle)
    : fallback.animationStyle;

  const bgStyle: PreloaderBgStyle = ['ohb_light', 'soft_sky', 'clean_white'].includes(String(input.bgStyle))
    ? (String(input.bgStyle) as PreloaderBgStyle)
    : fallback.bgStyle;

  const animationSize: PreloaderAnimationSize = ['compact', 'standard', 'large'].includes(String(input.animationSize))
    ? (String(input.animationSize) as PreloaderAnimationSize)
    : fallback.animationSize;

  return {
    enabled: input.enabled == null ? fallback.enabled : Boolean(input.enabled),
    durationSec,
    animationStyle,
    bgStyle,
    animationSize,
    showCampaignInfo: input.showCampaignInfo == null ? fallback.showCampaignInfo : Boolean(input.showCampaignInfo),
    welcomeTitle: sanitizeText(input.welcomeTitle, fallback.welcomeTitle, 120) || OFFICIAL_OHB_PRELOADER_CONFIG.welcomeTitle,
    welcomeSubtitle:
      sanitizeText(input.welcomeSubtitle, fallback.welcomeSubtitle, 160) || OFFICIAL_OHB_PRELOADER_CONFIG.welcomeSubtitle,
    vaccinationMessage:
      sanitizeText(input.vaccinationMessage, fallback.vaccinationMessage, 160) ||
      OFFICIAL_OHB_PRELOADER_CONFIG.vaccinationMessage,
    campaignSlogan:
      sanitizeText(input.campaignSlogan, fallback.campaignSlogan, 160) || OFFICIAL_OHB_PRELOADER_CONFIG.campaignSlogan,
    updatedAt: fallback.updatedAt,
  };
}

export async function getPreloaderConfig(db: DbClient): Promise<PreloaderConfigPayload> {
  const row = await db.queryOne<{ value_json: string; updated_at: string | null }>(
    `SELECT value_json, updated_at FROM system_settings WHERE key = 'preloader_config'`
  );
  if (!row) return { ...OFFICIAL_OHB_PRELOADER_CONFIG };
  try {
    const parsed = JSON.parse(row.value_json);
    const sanitized = sanitizePreloaderConfig(parsed, OFFICIAL_OHB_PRELOADER_CONFIG);
    return {
      ...sanitized,
      updatedAt: row.updated_at ? String(row.updated_at) : sanitized.updatedAt,
    };
  } catch {
    return { ...OFFICIAL_OHB_PRELOADER_CONFIG };
  }
}

export async function savePreloaderConfig(
  db: DbClient,
  actorId: number | null,
  raw: unknown
): Promise<PreloaderConfigPayload> {
  const current = await getPreloaderConfig(db);
  const sanitized = sanitizePreloaderConfig(raw, current);
  const now = new Date().toISOString();
  const payloadToStore: PreloaderConfigPayload = {
    ...sanitized,
    updatedAt: now,
  };

  const existing = await db.queryOne<{ key: string }>(
    `SELECT key FROM system_settings WHERE key = 'preloader_config'`
  );
  if (existing) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'preloader_config'`,
      [JSON.stringify(payloadToStore), actorId, now]
    );
  } else {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
       VALUES ('preloader_config', $1, $2, $3, $4)`,
      [
        JSON.stringify(payloadToStore),
        'Animated 10-second OHB polio vaccination preloader configuration',
        actorId,
        now,
      ]
    );
  }
  return payloadToStore;
}

/**
 * Validates uploaded image/favicon buffers using magic bytes and sanitizes SVG against XSS.
 */
export function validateAndSanitizeImageUpload(
  buffer: Buffer,
  originalName: string,
  slot: BrandingAssetSlot
): { ok: true; buffer: Buffer; mimeType: string; ext: string; widthPx: number | null; heightPx: number | null } | { ok: false; error: string } {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (buffer.length > 5 * 1024 * 1024) {
    return { ok: false, error: 'File size exceeds 5 MB maximum limit.' };
  }

  const ext = path.extname(originalName).toLowerCase();
  const isFaviconIcoSlot = slot === 'favicon_ico';
  const allowedExts = isFaviconIcoSlot
    ? ['.ico', '.png', '.svg']
    : ['.png', '.svg', '.jpg', '.jpeg', '.webp'];

  if (!allowedExts.includes(ext)) {
    return { ok: false, error: `Unsupported file extension "${ext}". Allowed: ${allowedExts.join(', ')}` };
  }

  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    const widthPx = buffer.readUInt32BE(16);
    const heightPx = buffer.readUInt32BE(20);
    return { ok: true, buffer, mimeType: 'image/png', ext: '.png', widthPx, heightPx };
  }

  // JPEG magic bytes: FF D8 FF
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ok: true, buffer, mimeType: 'image/jpeg', ext: ext === '.jpeg' ? '.jpeg' : '.jpg', widthPx: null, heightPx: null };
  }

  // WEBP magic bytes: RIFF....WEBP
  if (
    buffer.length >= 16 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ok: true, buffer, mimeType: 'image/webp', ext: '.webp', widthPx: null, heightPx: null };
  }

  // ICO magic bytes: 00 00 01 00
  if (buffer.length >= 6 && buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00) {
    const w = buffer[6] === 0 ? 256 : buffer[6];
    const h = buffer[7] === 0 ? 256 : buffer[7];
    return { ok: true, buffer, mimeType: 'image/x-icon', ext: '.ico', widthPx: w || null, heightPx: h || null };
  }

  // SVG XML inspection & sanitization
  if (ext === '.svg') {
    const rawSvg = buffer.toString('utf8').trim();
    if (!/<svg[\s>]/i.test(rawSvg) || !/<\/svg>/i.test(rawSvg)) {
      return { ok: false, error: 'Invalid SVG markup: missing <svg> root element.' };
    }
    const sanitized = rawSvg
      .replace(/<\?php[\s\S]*?\?>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
      .replace(/<object[\s\S]*?<\/object>/gi, '')
      .replace(/<embed[\s\S]*?>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|xlink:href|src)\s*=\s*["']\s*javascript:[^"']*["']/gi, '');

    const vbMatch = sanitized.match(/viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
    const widthPx = vbMatch ? Math.round(Number(vbMatch[1])) : null;
    const heightPx = vbMatch ? Math.round(Number(vbMatch[2])) : null;
    return {
      ok: true,
      buffer: Buffer.from(sanitized, 'utf8'),
      mimeType: 'image/svg+xml',
      ext: '.svg',
      widthPx: widthPx && Number.isFinite(widthPx) ? widthPx : null,
      heightPx: heightPx && Number.isFinite(heightPx) ? heightPx : null,
    };
  }

  return { ok: false, error: 'File contents do not match an allowed image signature (PNG, SVG, JPG, WEBP, or ICO).' };
}

export async function seedBrandingAndVisibilityDefaults(db: DbClient): Promise<void> {
  const existing = await db.queryOne<{ id: number }>(`SELECT id FROM branding_settings WHERE id = 1`);
  if (!existing) {
    await db.execute(
      `INSERT INTO branding_settings (
        id, system_name, full_name, short_name, organization_name, tagline, footer_text,
        contact_info, copyright_text, login_welcome_heading, login_subtitle, login_description,
        login_footer_text, login_announcement, primary_color, secondary_color, accent_color,
        sidebar_bg, header_bg, button_bg, button_text_color, dashboard_bg, card_bg, card_border_color,
        text_primary, text_secondary, footer_bg, footer_text_color, border_radius_px,
        heading_font, body_font, logo_max_height_px, show_footer_branding,
        header_style, sidebar_style, button_style, card_style
      ) VALUES (
        1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, 1,
        $32, $33, $34, $35
      )`,
      [
        OFFICIAL_OHB_BRANDING.systemName,
        OFFICIAL_OHB_BRANDING.fullName,
        OFFICIAL_OHB_BRANDING.shortName,
        OFFICIAL_OHB_BRANDING.organizationName,
        OFFICIAL_OHB_BRANDING.tagline,
        OFFICIAL_OHB_BRANDING.footerText,
        OFFICIAL_OHB_BRANDING.contactInfo,
        OFFICIAL_OHB_BRANDING.copyrightText,
        OFFICIAL_OHB_BRANDING.loginWelcomeHeading,
        OFFICIAL_OHB_BRANDING.loginSubtitle,
        OFFICIAL_OHB_BRANDING.loginDescription,
        OFFICIAL_OHB_BRANDING.loginFooterText,
        OFFICIAL_OHB_BRANDING.loginAnnouncement,
        OFFICIAL_OHB_BRANDING.primaryColor,
        OFFICIAL_OHB_BRANDING.secondaryColor,
        OFFICIAL_OHB_BRANDING.accentColor,
        OFFICIAL_OHB_BRANDING.sidebarBg,
        OFFICIAL_OHB_BRANDING.headerBg,
        OFFICIAL_OHB_BRANDING.buttonBg,
        OFFICIAL_OHB_BRANDING.buttonTextColor,
        OFFICIAL_OHB_BRANDING.dashboardBg,
        OFFICIAL_OHB_BRANDING.cardBg,
        OFFICIAL_OHB_BRANDING.cardBorderColor,
        OFFICIAL_OHB_BRANDING.textPrimary,
        OFFICIAL_OHB_BRANDING.textSecondary,
        OFFICIAL_OHB_BRANDING.footerBg,
        OFFICIAL_OHB_BRANDING.footerTextColor,
        OFFICIAL_OHB_BRANDING.borderRadiusPx,
        OFFICIAL_OHB_BRANDING.headingFont,
        OFFICIAL_OHB_BRANDING.bodyFont,
        OFFICIAL_OHB_BRANDING.logoMaxHeightPx,
        OFFICIAL_OHB_BRANDING.headerStyle,
        OFFICIAL_OHB_BRANDING.sidebarStyle,
        OFFICIAL_OHB_BRANDING.buttonStyle,
        OFFICIAL_OHB_BRANDING.cardStyle,
      ]
    );
  }

  // Seed default role visibility settings for every role & section idempotently
  const roles = await db.query<{ code: string }>(`SELECT code FROM roles`);
  for (const r of roles) {
    for (const s of CONFIGURABLE_SETTINGS_SECTIONS) {
      const exists = await db.queryOne<{ id: number }>(
        `SELECT id FROM role_settings_visibility WHERE role_code = $1 AND section_key = $2`,
        [r.code, s.key]
      );
      if (!exists) {
        await db.execute(
          `INSERT INTO role_settings_visibility (role_code, section_key, is_visible) VALUES ($1, $2, 1)`,
          [r.code, s.key]
        );
      }
    }
  }

  // Seed default animated preloader config idempotently
  const existingPreloader = await db.queryOne<{ key: string }>(
    `SELECT key FROM system_settings WHERE key = 'preloader_config'`
  );
  if (!existingPreloader) {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_at)
       VALUES ('preloader_config', $1, $2, $3)`,
      [
        JSON.stringify(OFFICIAL_OHB_PRELOADER_CONFIG),
        'Animated 10-second OHB polio vaccination preloader configuration',
        new Date().toISOString(),
      ]
    );
  }
}

export function mapBrandingRow(row: Record<string, unknown> | null): BrandingConfigPayload {
  if (!row) return { ...OFFICIAL_OHB_BRANDING };
  return {
    systemName: String(row.system_name || OFFICIAL_OHB_BRANDING.systemName),
    fullName: String(row.full_name || OFFICIAL_OHB_BRANDING.fullName),
    shortName: String(row.short_name || OFFICIAL_OHB_BRANDING.shortName),
    organizationName: String(row.organization_name || OFFICIAL_OHB_BRANDING.organizationName),
    tagline: String(row.tagline || OFFICIAL_OHB_BRANDING.tagline),
    footerText: String(row.footer_text || OFFICIAL_OHB_BRANDING.footerText),
    contactInfo: String(row.contact_info || ''),
    copyrightText: String(row.copyright_text || OFFICIAL_OHB_BRANDING.copyrightText),
    loginWelcomeHeading: String(row.login_welcome_heading || OFFICIAL_OHB_BRANDING.loginWelcomeHeading),
    loginSubtitle: String(row.login_subtitle || OFFICIAL_OHB_BRANDING.loginSubtitle),
    loginDescription: String(row.login_description || OFFICIAL_OHB_BRANDING.loginDescription),
    loginFooterText: String(row.login_footer_text || OFFICIAL_OHB_BRANDING.loginFooterText),
    loginAnnouncement: String(row.login_announcement || ''),
    primaryColor: String(row.primary_color || OFFICIAL_OHB_BRANDING.primaryColor),
    secondaryColor: String(row.secondary_color || OFFICIAL_OHB_BRANDING.secondaryColor),
    accentColor: String(row.accent_color || OFFICIAL_OHB_BRANDING.accentColor),
    sidebarBg: String(row.sidebar_bg || OFFICIAL_OHB_BRANDING.sidebarBg),
    headerBg: String(row.header_bg || OFFICIAL_OHB_BRANDING.headerBg),
    buttonBg: String(row.button_bg || OFFICIAL_OHB_BRANDING.buttonBg),
    buttonTextColor: String(row.button_text_color || OFFICIAL_OHB_BRANDING.buttonTextColor),
    dashboardBg: String(row.dashboard_bg || OFFICIAL_OHB_BRANDING.dashboardBg),
    cardBg: String(row.card_bg || OFFICIAL_OHB_BRANDING.cardBg),
    cardBorderColor: String(row.card_border_color || OFFICIAL_OHB_BRANDING.cardBorderColor),
    textPrimary: String(row.text_primary || OFFICIAL_OHB_BRANDING.textPrimary),
    textSecondary: String(row.text_secondary || OFFICIAL_OHB_BRANDING.textSecondary),
    footerBg: String(row.footer_bg || OFFICIAL_OHB_BRANDING.footerBg),
    footerTextColor: String(row.footer_text_color || OFFICIAL_OHB_BRANDING.footerTextColor),
    borderRadiusPx: Number(row.border_radius_px ?? OFFICIAL_OHB_BRANDING.borderRadiusPx),
    headingFont: String(row.heading_font || OFFICIAL_OHB_BRANDING.headingFont),
    bodyFont: String(row.body_font || OFFICIAL_OHB_BRANDING.bodyFont),
    logoMaxHeightPx: Number(row.logo_max_height_px ?? OFFICIAL_OHB_BRANDING.logoMaxHeightPx),
    showFooterBranding: row.show_footer_branding == null ? true : Boolean(row.show_footer_branding),
    headerStyle: String(row.header_style || OFFICIAL_OHB_BRANDING.headerStyle),
    sidebarStyle: String(row.sidebar_style || OFFICIAL_OHB_BRANDING.sidebarStyle),
    buttonStyle: String(row.button_style || OFFICIAL_OHB_BRANDING.buttonStyle),
    cardStyle: String(row.card_style || OFFICIAL_OHB_BRANDING.cardStyle),
    publishedAt: row.published_at ? String(row.published_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

export async function getActiveCampaignPublicSummary(db: DbClient): Promise<{
  campaignId: number | null;
  campaignYear: number | null;
  roundNumber: number | null;
  roundLabel: string | null;
  code: string | null;
  name: string | null;
  status: string | null;
}> {
  const settingRow = await db.queryOne<{ value_json: string }>(
    `SELECT value_json FROM system_settings WHERE key = 'active_campaign_selection'`
  );
  let targetCampaignId: number | null = null;
  if (settingRow) {
    try {
      const parsed = JSON.parse(settingRow.value_json) as { campaignId?: number };
      if (parsed.campaignId) targetCampaignId = Number(parsed.campaignId);
    } catch {
      // Fallback below
    }
  }

  let row: Record<string, unknown> | null = null;
  if (targetCampaignId) {
    row = await db.queryOne<Record<string, unknown>>(
      `SELECT c.id, c.code, c.name, c.campaign_year, c.round_number,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.status, c.status) AS effective_status
       FROM campaigns c
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       WHERE c.id = $1`,
      [targetCampaignId]
    );
  }

  if (!row) {
    row = await db.queryOne<Record<string, unknown>>(
      `SELECT c.id, c.code, c.name, c.campaign_year, c.round_number,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.status, c.status) AS effective_status
       FROM campaigns c
       LEFT JOIN campaign_years cy ON cy.id = c.campaign_year_id OR cy.year = c.campaign_year
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       ORDER BY COALESCE(cy.is_default, 0) DESC, c.campaign_year DESC,
                CASE WHEN c.status = 'ACTIVE' THEN 0 ELSE 1 END ASC, c.round_number ASC
       LIMIT 1`
    );
  }

  if (!row) {
    return {
      campaignId: null,
      campaignYear: null,
      roundNumber: null,
      roundLabel: null,
      code: null,
      name: null,
      status: null,
    };
  }

  return {
    campaignId: Number(row.id),
    campaignYear: Number(row.campaign_year),
    roundNumber: Number(row.round_number),
    roundLabel: String(row.effective_round_label || `Round ${row.round_number}`),
    code: String(row.code),
    name: String(row.name),
    status: String(row.effective_status),
  };
}

export async function getActiveBrandingBundle(db: DbClient) {
  const row = await db.queryOne<Record<string, unknown>>(`SELECT * FROM branding_settings WHERE id = 1`);
  const settings = mapBrandingRow(row);
  const assetRows = await db.query<Record<string, unknown>>(
    `SELECT * FROM branding_assets WHERE is_active = 1`
  );

  const assets: Partial<Record<BrandingAssetSlot, BrandingAssetInfo>> = {};
  for (const a of assetRows) {
    const slot = String(a.asset_slot) as BrandingAssetSlot;
    const diskPath = resolveSafeBrandingAssetPath(String(a.relative_path || a.stored_filename));
    if (!diskPath || !fs.existsSync(diskPath)) continue;
    const ver = encodeURIComponent(String(a.checksum_sha256 || '').slice(0, 10) || String(a.updated_at || '1'));
    assets[slot] = {
      slot,
      url: `/api/v1/branding/assets/${slot}?v=${ver}`,
      originalFilename: String(a.original_filename),
      mimeType: String(a.mime_type),
      fileSizeBytes: Number(a.file_size_bytes || 0),
      widthPx: a.width_px != null ? Number(a.width_px) : null,
      heightPx: a.height_px != null ? Number(a.height_px) : null,
      checksumSha256: String(a.checksum_sha256),
      updatedAt: String(a.updated_at),
    };
  }

  const activeCampaign = await getActiveCampaignPublicSummary(db);
  const preloader = await getPreloaderConfig(db);
  return {
    settings,
    assets,
    activeCampaign,
    preloader,
    defaults: OFFICIAL_OHB_BRANDING,
    preloaderDefaults: OFFICIAL_OHB_PRELOADER_CONFIG,
  };
}

export async function getVisibleSettingsForRole(db: DbClient, roleCode: string): Promise<string[]> {
  if (roleCode === 'SUPER_ADMIN') {
    return [
      ...CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key),
      'brandingSettings',
      'emailSettings',
      'systemAdmin',
    ];
  }
  const rows = await db.query<{ section_key: string; is_visible: number }>(
    `SELECT section_key, is_visible FROM role_settings_visibility WHERE role_code = $1`,
    [roleCode]
  );
  if (rows.length === 0) {
    return CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key);
  }
  const hiddenSet = new Set(rows.filter((r) => !r.is_visible).map((r) => r.section_key));
  return CONFIGURABLE_SETTINGS_SECTIONS.map((s) => s.key).filter((k) => !hiddenSet.has(k));
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
