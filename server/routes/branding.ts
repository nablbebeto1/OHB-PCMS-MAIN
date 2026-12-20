import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, recordAuditLog, requireSuperAdmin } from '../middleware/auth.ts';
import {
  BRANDING_ASSET_SLOTS,
  type BrandingAssetSlot,
  OFFICIAL_OHB_BRANDING,
  OFFICIAL_OHB_PRELOADER_CONFIG,
  getActiveBrandingBundle,
  getBrandingUploadDir,
  getPreloaderConfig,
  mapBrandingRow,
  resolveSafeBrandingAssetPath,
  sanitizeHexColor,
  sanitizeText,
  savePreloaderConfig,
  sha256Buffer,
  validateAndSanitizeImageUpload,
} from '../services/brandingService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function isValidSlot(val: string): val is BrandingAssetSlot {
  return (BRANDING_ASSET_SLOTS as readonly string[]).includes(val);
}

export function createBrandingRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);

  // Public: active branding settings, uploaded asset URLs, and active campaign banner
  router.get('/active', asyncHandler(async (_req: Request, res: Response, next) => {
    try {
      const bundle = await getActiveBrandingBundle(db);
      res.json(bundle);
    } catch (err) {
      next(err);
    }
  }));

  // Public: dynamic Web App Manifest reflecting customized icons, title, and theme color
  router.get('/manifest.webmanifest', asyncHandler(async (_req: Request, res: Response, next) => {
    try {
      const bundle = await getActiveBrandingBundle(db);
    const icons: Array<{ src: string; sizes: string; type: string }> = [];
    if (bundle.assets.favicon_png) {
      icons.push({
        src: bundle.assets.favicon_png.url,
        sizes: '192x192',
        type: bundle.assets.favicon_png.mimeType,
      });
    }
    if (bundle.assets.apple_touch_icon) {
      icons.push({
        src: bundle.assets.apple_touch_icon.url,
        sizes: '512x512',
        type: bundle.assets.apple_touch_icon.mimeType,
      });
    }
    if (icons.length === 0) {
      icons.push({
        src: '/assets/ohb-logo.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      });
    }

      res.type('application/manifest+json').json({
        name: bundle.settings.fullName,
        short_name: bundle.settings.shortName,
        description: bundle.settings.tagline,
        start_url: '/',
        display: 'standalone',
        background_color: bundle.settings.dashboardBg,
        theme_color: bundle.settings.secondaryColor,
        icons,
      });
    } catch (err) {
      next(err);
    }
  }));

  // Public: safely serve uploaded branding asset from persistent ./uploads/branding directory
  router.get('/assets/:slot', asyncHandler(async (req: Request, res: Response) => {
    const rawSlot = String(req.params.slot || '').trim();
    if (!isValidSlot(rawSlot)) {
      res.status(404).json({ detail: 'Unknown branding asset slot.' });
      return;
    }

    const row = await db.queryOne<{
      stored_filename: string;
      relative_path: string;
      mime_type: string;
      checksum_sha256: string;
    }>(`SELECT stored_filename, relative_path, mime_type, checksum_sha256 FROM branding_assets WHERE asset_slot = $1 AND is_active = 1`, [
      rawSlot,
    ]);

    if (!row) {
      res.status(404).json({ detail: 'No custom asset configured for this slot.' });
      return;
    }

    const safePath = resolveSafeBrandingAssetPath(row.relative_path || row.stored_filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ detail: 'Branding asset file missing on disk.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('ETag', `"${row.checksum_sha256.slice(0, 16)}"`);
    res.sendFile(safePath);
  }));

  // Protected SUPER_ADMIN endpoints
  async function saveBrandingFields(
    actorId: number,
    actorUsername: string,
    body: Record<string, unknown>,
    publish: boolean,
    req: Request
  ) {
    const prevRow = await db.queryOne<Record<string, unknown>>(`SELECT * FROM branding_settings WHERE id = 1`);
    const prev = mapBrandingRow(prevRow);
    const now = new Date().toISOString();
    if (!prevRow) {
      await db.execute(
        `INSERT INTO branding_settings (id, system_name, full_name, short_name, organization_name)
         VALUES (1, $1, $2, $3, $4)`,
        [OFFICIAL_OHB_BRANDING.systemName, OFFICIAL_OHB_BRANDING.fullName, OFFICIAL_OHB_BRANDING.shortName, OFFICIAL_OHB_BRANDING.organizationName]
      );
    }

    const next = {
      systemName: sanitizeText(body.systemName, prev.systemName, 80) || OFFICIAL_OHB_BRANDING.systemName,
      fullName: sanitizeText(body.fullName, prev.fullName, 160) || OFFICIAL_OHB_BRANDING.fullName,
      shortName: sanitizeText(body.shortName, prev.shortName, 40) || OFFICIAL_OHB_BRANDING.shortName,
      organizationName: sanitizeText(body.organizationName, prev.organizationName, 120) || OFFICIAL_OHB_BRANDING.organizationName,
      tagline: sanitizeText(body.tagline, prev.tagline, 160) || OFFICIAL_OHB_BRANDING.tagline,
      footerText: sanitizeText(body.footerText, prev.footerText, 180) || OFFICIAL_OHB_BRANDING.footerText,
      contactInfo: sanitizeText(body.contactInfo, prev.contactInfo, 200),
      copyrightText: sanitizeText(body.copyrightText, prev.copyrightText, 120),
      loginWelcomeHeading: sanitizeText(body.loginWelcomeHeading, prev.loginWelcomeHeading, 120) || OFFICIAL_OHB_BRANDING.loginWelcomeHeading,
      loginSubtitle: sanitizeText(body.loginSubtitle, prev.loginSubtitle, 180) || OFFICIAL_OHB_BRANDING.loginSubtitle,
      loginDescription: sanitizeText(body.loginDescription, prev.loginDescription, 400),
      loginFooterText: sanitizeText(body.loginFooterText, prev.loginFooterText, 180) || OFFICIAL_OHB_BRANDING.loginFooterText,
      loginAnnouncement: sanitizeText(body.loginAnnouncement, prev.loginAnnouncement, 300),
      primaryColor: sanitizeHexColor(body.primaryColor, prev.primaryColor),
      secondaryColor: sanitizeHexColor(body.secondaryColor, prev.secondaryColor),
      accentColor: sanitizeHexColor(body.accentColor, prev.accentColor),
      sidebarBg: sanitizeHexColor(body.sidebarBg, prev.sidebarBg),
      headerBg: sanitizeHexColor(body.headerBg, prev.headerBg),
      buttonBg: sanitizeHexColor(body.buttonBg, prev.buttonBg),
      buttonTextColor: sanitizeHexColor(body.buttonTextColor, prev.buttonTextColor),
      dashboardBg: sanitizeHexColor(body.dashboardBg, prev.dashboardBg),
      cardBg: sanitizeHexColor(body.cardBg, prev.cardBg),
      cardBorderColor: sanitizeHexColor(body.cardBorderColor, prev.cardBorderColor),
      textPrimary: sanitizeHexColor(body.textPrimary, prev.textPrimary),
      textSecondary: sanitizeHexColor(body.textSecondary, prev.textSecondary),
      footerBg: sanitizeHexColor(body.footerBg, prev.footerBg),
      footerTextColor: sanitizeHexColor(body.footerTextColor, prev.footerTextColor),
      borderRadiusPx: Math.min(24, Math.max(0, Number(body.borderRadiusPx ?? prev.borderRadiusPx) || 0)),
      headingFont: sanitizeText(body.headingFont, prev.headingFont, 80) || OFFICIAL_OHB_BRANDING.headingFont,
      bodyFont: sanitizeText(body.bodyFont, prev.bodyFont, 80) || OFFICIAL_OHB_BRANDING.bodyFont,
      logoMaxHeightPx: Math.min(120, Math.max(20, Number(body.logoMaxHeightPx ?? prev.logoMaxHeightPx) || 40)),
      showFooterBranding: body.showFooterBranding == null ? prev.showFooterBranding : Boolean(body.showFooterBranding),
      headerStyle: ['light', 'tinted', 'bordered'].includes(String(body.headerStyle)) ? String(body.headerStyle) : prev.headerStyle,
      sidebarStyle: ['light', 'tinted', 'bordered'].includes(String(body.sidebarStyle)) ? String(body.sidebarStyle) : prev.sidebarStyle,
      buttonStyle: ['solid', 'rounded', 'sharp'].includes(String(body.buttonStyle)) ? String(body.buttonStyle) : prev.buttonStyle,
      cardStyle: ['bordered', 'elevated', 'flat'].includes(String(body.cardStyle)) ? String(body.cardStyle) : prev.cardStyle,
    };

    await db.execute(
      `UPDATE branding_settings SET
        system_name = $1, full_name = $2, short_name = $3, organization_name = $4,
        tagline = $5, footer_text = $6, contact_info = $7, copyright_text = $8,
        login_welcome_heading = $9, login_subtitle = $10, login_description = $11,
        login_footer_text = $12, login_announcement = $13,
        primary_color = $14, secondary_color = $15, accent_color = $16,
        sidebar_bg = $17, header_bg = $18, button_bg = $19, button_text_color = $20,
        dashboard_bg = $21, card_bg = $22, card_border_color = $23,
        text_primary = $24, text_secondary = $25, footer_bg = $26, footer_text_color = $27,
        border_radius_px = $28, heading_font = $29, body_font = $30,
        logo_max_height_px = $31, show_footer_branding = $32,
        header_style = $33, sidebar_style = $34, button_style = $35, card_style = $36,
        updated_by = $37,
        published_at = COALESCE($38, published_at),
        updated_at = $39
       WHERE id = 1`,
      [
        next.systemName,
        next.fullName,
        next.shortName,
        next.organizationName,
        next.tagline,
        next.footerText,
        next.contactInfo,
        next.copyrightText,
        next.loginWelcomeHeading,
        next.loginSubtitle,
        next.loginDescription,
        next.loginFooterText,
        next.loginAnnouncement,
        next.primaryColor,
        next.secondaryColor,
        next.accentColor,
        next.sidebarBg,
        next.headerBg,
        next.buttonBg,
        next.buttonTextColor,
        next.dashboardBg,
        next.cardBg,
        next.cardBorderColor,
        next.textPrimary,
        next.textSecondary,
        next.footerBg,
        next.footerTextColor,
        next.borderRadiusPx,
        next.headingFont,
        next.bodyFont,
        next.logoMaxHeightPx,
        next.showFooterBranding ? 1 : 0,
        next.headerStyle,
        next.sidebarStyle,
        next.buttonStyle,
        next.cardStyle,
        actorId,
        publish ? now : null,
        now,
      ]
    );

    const nextPreloader =
      body.preloader && typeof body.preloader === 'object'
        ? await savePreloaderConfig(db, actorId, body.preloader)
        : await getPreloaderConfig(db);

    const actionName = publish ? 'PUBLISHED' : 'SETTINGS_SAVED';
    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ($1, $2, $3, $4, $5)`,
      [actionName, JSON.stringify(prev), JSON.stringify({ ...next, preloader: nextPreloader }), actorId, actorUsername]
    );

    await recordAuditLog(db, {
      actorUserId: actorId,
      actorUsername,
      action: publish ? 'BRANDING_PUBLISHED' : 'BRANDING_SETTINGS_UPDATED',
      entityType: 'branding_settings',
      entityId: 1,
      beforeState: prev,
      afterState: { ...next, preloader: nextPreloader },
      req,
    });

    return getActiveBrandingBundle(db);
  }

  router.put('/settings', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const bundle = await saveBrandingFields(actor.id, actor.username, (req.body ?? {}) as Record<string, unknown>, false, req);
    res.json(bundle);
  }));

  router.post('/publish', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const bundle = await saveBrandingFields(actor.id, actor.username, (req.body ?? {}) as Record<string, unknown>, true, req);
    res.json(bundle);
  }));

  router.put('/preloader', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const prevPreloader = await getPreloaderConfig(db);
    const nextPreloader = await savePreloaderConfig(db, actor.id, req.body ?? {});

    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('PRELOADER_UPDATED', $1, $2, $3, $4)`,
      [JSON.stringify(prevPreloader), JSON.stringify(nextPreloader), actor.id, actor.username]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'PRELOADER_SETTINGS_UPDATED',
      entityType: 'system_settings',
      beforeState: prevPreloader,
      afterState: nextPreloader,
      req,
    });

    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  }));

  router.post('/preloader/reset', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const prevPreloader = await getPreloaderConfig(db);
    const nextPreloader = await savePreloaderConfig(db, actor.id, OFFICIAL_OHB_PRELOADER_CONFIG);

    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('PRELOADER_RESET', $1, $2, $3, $4)`,
      [JSON.stringify(prevPreloader), JSON.stringify(nextPreloader), actor.id, actor.username]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'PRELOADER_RESTORED_DEFAULT',
      entityType: 'system_settings',
      beforeState: prevPreloader,
      afterState: nextPreloader,
      req,
    });

    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  }));

  router.post(
    '/assets/:slot',
    requireAuth,
    requireSuperAdmin,
    upload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      const actor = req.authUser!;
      const rawSlot = String(req.params.slot || '').trim();
      if (!isValidSlot(rawSlot)) {
        res.status(400).json({ detail: `Invalid asset slot "${rawSlot}".` });
        return;
      }
      if (!req.file) {
        res.status(400).json({ detail: 'Image or favicon file is required.' });
        return;
      }

      const validated = validateAndSanitizeImageUpload(req.file.buffer, req.file.originalname, rawSlot);
      if (!validated.ok) {
        res.status(400).json({ detail: validated.error });
        return;
      }

      const dir = getBrandingUploadDir();
      const checksum = sha256Buffer(validated.buffer);
      const storedFilename = `${rawSlot}_${checksum.slice(0, 12)}${validated.ext}`;
      const diskPath = path.resolve(dir, storedFilename);
      if (!diskPath.startsWith(dir + path.sep)) {
        res.status(400).json({ detail: 'Invalid destination path.' });
        return;
      }

      const prevAsset = await db.queryOne<{ stored_filename: string; relative_path: string; original_filename: string }>(
        `SELECT stored_filename, relative_path, original_filename FROM branding_assets WHERE asset_slot = $1`,
        [rawSlot]
      );

      fs.writeFileSync(diskPath, validated.buffer);

      if (prevAsset && prevAsset.stored_filename !== storedFilename) {
        const oldPath = resolveSafeBrandingAssetPath(prevAsset.relative_path || prevAsset.stored_filename);
        if (oldPath && fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }

      const now = new Date().toISOString();
      if (prevAsset) {
        await db.execute(
          `UPDATE branding_assets SET
            original_filename = $1, stored_filename = $2, relative_path = $3, mime_type = $4,
            file_size_bytes = $5, width_px = $6, height_px = $7, checksum_sha256 = $8,
            is_active = 1, uploaded_by = $9, updated_at = $10
           WHERE asset_slot = $11`,
          [
            req.file.originalname.slice(0, 180),
            storedFilename,
            storedFilename,
            validated.mimeType,
            validated.buffer.length,
            validated.widthPx,
            validated.heightPx,
            checksum,
            actor.id,
            now,
            rawSlot,
          ]
        );
      } else {
        await db.execute(
          `INSERT INTO branding_assets (
            asset_slot, original_filename, stored_filename, relative_path, mime_type,
            file_size_bytes, width_px, height_px, checksum_sha256, is_active, uploaded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11)`,
          [
            rawSlot,
            req.file.originalname.slice(0, 180),
            storedFilename,
            storedFilename,
            validated.mimeType,
            validated.buffer.length,
            validated.widthPx,
            validated.heightPx,
            checksum,
            actor.id,
            now,
          ]
        );
      }

      await db.execute(
        `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
         VALUES ('ASSET_UPLOADED', $1, $2, $3, $4)`,
        [
          prevAsset ? JSON.stringify(prevAsset) : null,
          JSON.stringify({ slot: rawSlot, filename: req.file.originalname, mimeType: validated.mimeType, sizeBytes: validated.buffer.length }),
          actor.id,
          actor.username,
        ]
      );

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BRANDING_ASSET_UPLOADED',
        entityType: 'branding_assets',
        afterState: { slot: rawSlot, filename: req.file.originalname, mimeType: validated.mimeType, sizeBytes: validated.buffer.length },
        req,
      });

      const bundle = await getActiveBrandingBundle(db);
      res.status(201).json(bundle);
    })
  );

  router.delete('/assets/:slot', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const rawSlot = String(req.params.slot || '').trim();
    if (!isValidSlot(rawSlot)) {
      res.status(400).json({ detail: `Invalid asset slot "${rawSlot}".` });
      return;
    }

    const prevAsset = await db.queryOne<{ id: number; stored_filename: string; relative_path: string; original_filename: string }>(
      `SELECT id, stored_filename, relative_path, original_filename FROM branding_assets WHERE asset_slot = $1`,
      [rawSlot]
    );

    if (prevAsset) {
      const diskPath = resolveSafeBrandingAssetPath(prevAsset.relative_path || prevAsset.stored_filename);
      if (diskPath && fs.existsSync(diskPath)) {
        fs.unlinkSync(diskPath);
      }
      await db.execute(`DELETE FROM branding_assets WHERE asset_slot = $1`, [rawSlot]);

      await db.execute(
        `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
         VALUES ('ASSET_DELETED', $1, $2, $3, $4)`,
        [JSON.stringify(prevAsset), JSON.stringify({ slot: rawSlot, restoredDefault: true }), actor.id, actor.username]
      );

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BRANDING_ASSET_DELETED',
        entityType: 'branding_assets',
        entityId: prevAsset.id,
        beforeState: prevAsset,
        req,
      });
    }

    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  }));

  router.post('/restore-default', requireAuth, requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const resetAssets = req.body?.resetAssets !== false;
    const prevRow = await db.queryOne<Record<string, unknown>>(`SELECT * FROM branding_settings WHERE id = 1`);
    const prev = mapBrandingRow(prevRow);

    if (resetAssets) {
      const assets = await db.query<{ stored_filename: string; relative_path: string }>(
        `SELECT stored_filename, relative_path FROM branding_assets`
      );
      for (const a of assets) {
        const diskPath = resolveSafeBrandingAssetPath(a.relative_path || a.stored_filename);
        if (diskPath && fs.existsSync(diskPath)) {
          fs.unlinkSync(diskPath);
        }
      }
      await db.execute(`DELETE FROM branding_assets`);
    }

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE branding_settings SET
        system_name = $1, full_name = $2, short_name = $3, organization_name = $4,
        tagline = $5, footer_text = $6, contact_info = $7, copyright_text = $8,
        login_welcome_heading = $9, login_subtitle = $10, login_description = $11,
        login_footer_text = $12, login_announcement = $13,
        primary_color = $14, secondary_color = $15, accent_color = $16,
        sidebar_bg = $17, header_bg = $18, button_bg = $19, button_text_color = $20,
        dashboard_bg = $21, card_bg = $22, card_border_color = $23,
        text_primary = $24, text_secondary = $25, footer_bg = $26, footer_text_color = $27,
        border_radius_px = $28, heading_font = $29, body_font = $30,
        logo_max_height_px = $31, show_footer_branding = 1,
        header_style = $32, sidebar_style = $33, button_style = $34, card_style = $35,
        updated_by = $36, published_at = $37, updated_at = $38
       WHERE id = 1`,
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
        actor.id,
        now,
        now,
      ]
    );

    if (req.body?.resetPreloader !== false) {
      await savePreloaderConfig(db, actor.id, OFFICIAL_OHB_PRELOADER_CONFIG);
    }

    await db.execute(
      `INSERT INTO branding_history (action, previous_state_json, new_state_json, actor_user_id, actor_username)
       VALUES ('RESTORED_DEFAULT', $1, $2, $3, $4)`,
      [JSON.stringify(prev), JSON.stringify({ ...OFFICIAL_OHB_BRANDING, resetAssets }), actor.id, actor.username]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'BRANDING_RESTORED_OFFICIAL_DEFAULT',
      entityType: 'branding_settings',
      entityId: 1,
      beforeState: prev,
      afterState: { resetAssets },
      req,
    });

    const bundle = await getActiveBrandingBundle(db);
    res.json(bundle);
  }));

  router.get('/history', requireAuth, requireSuperAdmin, asyncHandler(async (_req: Request, res: Response) => {
    const history = await db.query(
      `SELECT id, action, actor_username, created_at FROM branding_history ORDER BY id DESC LIMIT 50`
    );
    res.json({ history });
  }));

  return router;
}
