import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

export function createZeroDoseRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('zeroDose'));

  // List zero-dose & under-vaccinated records + deduplicated follow-up balance
  router.get('/', requirePermission('zero_dose:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const scope = buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id');

    const zeroDose = await db.query<Record<string, unknown>>(
      `SELECT zd.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, cd.day_number
       FROM zero_dose_records zd
       JOIN woredas w ON w.id = zd.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = zd.campaign_day_id
       WHERE zd.campaign_id = $1 AND ${scope.sql}
       ORDER BY COALESCE(cd.day_number, 0) DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );

    const underVaccinated = await db.query<Record<string, unknown>>(
      `SELECT uv.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, cd.day_number
       FROM under_vaccinated_records uv
       JOIN woredas w ON w.id = uv.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = uv.campaign_day_id
       WHERE uv.campaign_id = $1 AND ${scope.sql}
       ORDER BY COALESCE(cd.day_number, 0) DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );

    res.json({ zeroDose, underVaccinated });
  }));

  // Add unique child or deduplicated cohort follow-up entry
  router.post('/', requirePermission('zero_dose:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      recordType,
      campaignId,
      campaignDayId,
      woredaId,
      settlementId,
      identifiedCount,
      linkedCount,
      vaccinatedCount,
      uniqueChildCode,
      followUpNotes,
    } = req.body ?? {};

    if (!campaignId || !woredaId || !['ZERO_DOSE', 'UNDER_VACCINATED'].includes(String(recordType))) {
      res.status(400).json({ detail: 'recordType (ZERO_DOSE | UNDER_VACCINATED), campaignId, and woredaId are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const table = recordType === 'ZERO_DOSE' ? 'zero_dose_records' : 'under_vaccinated_records';
    const cleanCode = uniqueChildCode ? String(uniqueChildCode).trim() : null;

    // Prevent double counting unique child codes across campaign days
    if (cleanCode) {
      const duplicateChild = await db.queryOne<{ id: number }>(
        `SELECT id FROM ${table} WHERE campaign_id = $1 AND LOWER(unique_child_code) = LOWER($2)`,
        [Number(campaignId), cleanCode]
      );
      if (duplicateChild) {
        res.status(409).json({
          detail: `Child registry code "${cleanCode}" is already recorded in this campaign. Update the existing follow-up record instead of double-counting.`,
          existingId: duplicateChild.id,
        });
        return;
      }
    }

    const id = await db.insertReturningId(
      `INSERT INTO ${table} (
        campaign_id, campaign_day_id, woreda_id, settlement_id,
        identified_count, linked_count, vaccinated_count, unique_child_code,
        dedup_verified, follow_up_notes, recorded_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        settlementId ? Number(settlementId) : null,
        Math.max(0, Number(identifiedCount || 0)),
        Math.max(0, Number(linkedCount || 0)),
        Math.max(0, Number(vaccinatedCount || 0)),
        cleanCode,
        followUpNotes || null,
        actor.id,
      ]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: `${recordType}_CREATED`,
      entityType: table,
      entityId: id,
      afterState: req.body,
      req,
    });
    res.status(201).json({ id });
  }));

  return router;
}

export function createTeamsAndSocMobRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('teamsAndSocMob'));

  // Vaccination Team Management
  router.get('/teams', requirePermission('teams:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'vt.campaign_id = $1';
    if (campaignDayId) {
      where += ` AND vt.campaign_day_id = $${idx++}`;
      params.push(campaignDayId);
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const rows = await db.query<Record<string, unknown>>(
      `SELECT vt.*, w.name AS woreda_name, z.name AS zone_name, cd.day_number, cd.day_label,
              CASE WHEN vt.teams_expected_to_report > vt.teams_reported THEN vt.teams_expected_to_report - vt.teams_reported ELSE 0 END AS missing_reports
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, z.name, w.name`,
      [...params, ...scope.params]
    );
    res.json({ teams: rows });
  }));

  router.post('/teams', requirePermission('teams:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      teamsDeployed,
      teamsExpectedToReport,
      teamsReported,
      geographicalAssignmentNote,
      performanceNotes,
    } = req.body ?? {};

    if (!campaignId || !campaignDayId || !woredaId) {
      res.status(400).json({ detail: 'campaignId, campaignDayId, and woredaId are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const now = new Date().toISOString();
    const existing = await db.queryOne<{ id: number }>(
      `SELECT id FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
      [Number(campaignId), Number(campaignDayId), Number(woredaId)]
    );

    let id: number;
    if (existing) {
      await db.execute(
        `UPDATE vaccination_teams SET
          teams_deployed = $1, teams_expected_to_report = $2, teams_reported = $3,
          geographical_assignment_note = $4, performance_notes = $5, updated_at = $6
         WHERE id = $7`,
        [
          Math.max(0, Number(teamsDeployed || 0)),
          Math.max(0, Number(teamsExpectedToReport || 0)),
          Math.max(0, Number(teamsReported || 0)),
          geographicalAssignmentNote || null,
          performanceNotes || null,
          now,
          existing.id,
        ]
      );
      id = existing.id;
    } else {
      id = await db.insertReturningId(
        `INSERT INTO vaccination_teams (
          campaign_id, campaign_day_id, woreda_id, teams_deployed,
          teams_expected_to_report, teams_reported, geographical_assignment_note, performance_notes, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          Number(campaignId),
          Number(campaignDayId),
          Number(woredaId),
          Math.max(0, Number(teamsDeployed || 0)),
          Math.max(0, Number(teamsExpectedToReport || 0)),
          Math.max(0, Number(teamsReported || 0)),
          geographicalAssignmentNote || null,
          performanceNotes || null,
          now,
        ]
      );
    }

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'VACCINATION_TEAMS_UPSERTED',
      entityType: 'vaccination_teams',
      entityId: id,
      afterState: req.body,
      req,
    });
    res.json({ id });
  }));

  // Social Mobilization Daily & Cumulative
  router.get('/social-mobilization', requirePermission('socmob:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const scope = buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id');

    const daily = await db.query(
      `SELECT sm.*, w.name AS woreda_name, z.name AS zone_name, cd.day_number, cd.day_label
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_days cd ON cd.id = sm.campaign_day_id
       WHERE sm.campaign_id = $1 AND ${scope.sql}
       ORDER BY cd.day_number DESC, z.name, w.name`,
      [campaignId, ...scope.params]
    );

    const cumulative = await db.query(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              COALESCE(SUM(sm.households_visited), 0) AS total_households_visited,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS total_group_discussions,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS total_home_ipc
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sm.campaign_id = $1 AND ${scope.sql}
       GROUP BY w.id, w.name, z.name
       ORDER BY z.name, w.name`,
      [campaignId, ...scope.params]
    );

    res.json({ daily, cumulative });
  }));

  router.post('/social-mobilization', requirePermission('socmob:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      householdsVisited,
      caregiversGroupDiscussions,
      caregiversHomeIpc,
    } = req.body ?? {};

    if (!campaignId || !campaignDayId || !woredaId) {
      res.status(400).json({ detail: 'campaignId, campaignDayId, and woredaId are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const now = new Date().toISOString();
    const existing = await db.queryOne<{ id: number }>(
      `SELECT id FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
      [Number(campaignId), Number(campaignDayId), Number(woredaId)]
    );

    let id: number;
    if (existing) {
      await db.execute(
        `UPDATE social_mobilization_records SET
          households_visited = $1, caregivers_group_discussions = $2, caregivers_home_ipc = $3, updated_at = $4
         WHERE id = $5`,
        [
          Math.max(0, Number(householdsVisited || 0)),
          Math.max(0, Number(caregiversGroupDiscussions || 0)),
          Math.max(0, Number(caregiversHomeIpc || 0)),
          now,
          existing.id,
        ]
      );
      id = existing.id;
    } else {
      id = await db.insertReturningId(
        `INSERT INTO social_mobilization_records (
          campaign_id, campaign_day_id, woreda_id, households_visited,
          caregivers_group_discussions, caregivers_home_ipc, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          Number(campaignId),
          Number(campaignDayId),
          Number(woredaId),
          Math.max(0, Number(householdsVisited || 0)),
          Math.max(0, Number(caregiversGroupDiscussions || 0)),
          Math.max(0, Number(caregiversHomeIpc || 0)),
          now,
        ]
      );
    }

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SOCMOB_UPSERTED',
      entityType: 'social_mobilization_records',
      entityId: id,
      afterState: req.body,
      req,
    });
    res.json({ id });
  }));

  return router;
}

import { registerCommandCenterRoutes } from './commandCenter.ts';
import { registerSystemAdminRoutes } from './systemAdmin.ts';

export function createAdminRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);

  // Executive Dashboard, Analytics, 5-Screen Command Room, Early Warnings & GIS
  registerCommandCenterRoutes(router, db);
  // Super-Admin-only Settings Visibility, Complete Backups & Restore, and Submitted Data Reset
  registerSystemAdminRoutes(router, db);

  // Notification Center
  router.get('/notifications', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const notifications = await db.query(
      `SELECT * FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.id]
    );
    res.json({ notifications });
  }));

  router.post('/notifications/:id/read', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    await db.execute(
      `UPDATE notifications SET is_read = 1, read_at = $1 WHERE id = $2 AND recipient_user_id = $3`,
      [new Date().toISOString(), Number(req.params.id), user.id]
    );
    res.json({ ok: true });
  }));

  // Audit Log
  router.get('/audit-logs', requireSettingVisible('auditNotifications'), requirePermission('audit:read'), asyncHandler(async (req: Request, res: Response) => {
    const actionFilter = req.query.action ? String(req.query.action) : null;
    const logs = actionFilter
      ? await db.query(`SELECT * FROM audit_logs WHERE action = $1 ORDER BY created_at DESC LIMIT 200`, [actionFilter])
      : await db.query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`);
    res.json({ logs });
  }));

  // System Settings
  router.get('/settings', requireSettingVisible('campaignSettings'), requirePermission('campaign:read'), asyncHandler(async (_req: Request, res: Response) => {
    const settings = await db.query(`SELECT * FROM system_settings ORDER BY key`);
    res.json({ settings });
  }));

  router.put('/settings', requireSettingVisible('campaignSettings'), requirePermission('settings:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { updates } = req.body ?? {};
    if (!Array.isArray(updates)) {
      res.status(400).json({ detail: 'updates array is required.' });
      return;
    }
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      for (const u of updates) {
        const key = String(u?.key || '').trim();
        if (!key || !/^[a-zA-Z0-9_.:-]+$/.test(key)) continue;
        const valJson = JSON.stringify(u.value ?? null);
        const existing = await tx.queryOne<{ key: string }>(
          `SELECT key FROM system_settings WHERE key = $1`,
          [key]
        );
        if (existing) {
          await tx.execute(
            `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = $4`,
            [valJson, actor.id, now, key]
          );
        } else {
          await tx.execute(
            `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [key, valJson, u?.description ? String(u.description) : 'Administrator configured setting', actor.id, now]
          );
        }
      }
    });
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SYSTEM_SETTINGS_UPDATED',
      entityType: 'system_settings',
      afterState: updates,
      req,
    });
    res.json({ ok: true });
  }));

  return router;
}
