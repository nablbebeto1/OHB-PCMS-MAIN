import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import { initializeYearAndRounds } from '../db/campaignSetup.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import { getActiveCampaignPublicSummary } from '../services/brandingService.ts';
import { sendEmailNotification } from '../services/emailService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

export function createCampaignsRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);

  router.get('/', requirePermission('campaign:read'), asyncHandler(async (_req: Request, res: Response) => {
    const campaigns = await db.query<Record<string, unknown>>(
      `SELECT c.*,
              cy.id AS joined_year_id,
              cy.name AS year_name,
              cy.status AS year_status,
              cy.is_active AS year_is_active,
              cy.is_default AS year_is_default,
              cr.id AS campaign_round_id,
              COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.is_active, CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END) AS round_is_active,
              COALESCE(cr.status, c.status) AS round_status
       FROM campaigns c
       LEFT JOIN campaign_years cy ON cy.id = c.campaign_year_id OR cy.year = c.campaign_year
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       ORDER BY c.campaign_year DESC, c.round_number ASC, c.id ASC`
    );
    const yearsRows = await db.query<Record<string, unknown>>(
      `SELECT * FROM campaign_years ORDER BY year DESC, id DESC`
    );
    const days = await db.query(
      `SELECT * FROM campaign_days ORDER BY campaign_id, day_number`
    );
    const daysMap = new Map<number, typeof days>();
    for (const d of days) {
      const cid = Number(d.campaign_id);
      const list = daysMap.get(cid) ?? [];
      list.push(d);
      daysMap.set(cid, list);
    }

    const enrichedCampaigns: Array<Record<string, unknown>> = campaigns.map((c) => ({
      ...c,
      id: Number(c.id),
      campaign_year: Number(c.campaign_year),
      campaign_year_id: Number(c.campaign_year_id || c.joined_year_id || 0) || null,
      round_number: Number(c.round_number),
      round_label: String(c.effective_round_label || `Round ${c.round_number}`),
      round_is_active: Boolean(c.round_is_active),
      year_is_active: Boolean(c.year_is_active ?? 1),
      year_is_default: Boolean(c.year_is_default),
      nopv2_doses_per_vial: Number(c.nopv2_doses_per_vial || 50),
      bopv_doses_per_vial: Number(c.bopv_doses_per_vial || 20),
      total_days: Number(c.total_days || 6),
      target_divisor_days: Number(c.target_divisor_days || 4),
      wastage_alert_threshold_pct: Number(c.wastage_alert_threshold_pct ?? 15),
      vaccines_used: JSON.parse(String(c.vaccines_used_json || '["nOPV2","bOPV"]')),
      include_60_120m_in_total: Boolean(c.include_60_120m_in_total),
      include_lost_in_wastage: Boolean(c.include_lost_in_wastage),
      days: (daysMap.get(Number(c.id)) ?? []).map((d) => ({
        ...d,
        id: Number(d.id),
        campaign_id: Number(d.campaign_id),
        day_number: Number(d.day_number),
        is_locked: Boolean(d.is_locked),
      })),
    }));

    const years = yearsRows.map((y) => ({
      ...y,
      id: Number(y.id),
      year: Number(y.year),
      is_active: Boolean(y.is_active),
      is_default: Boolean(y.is_default),
      rounds: enrichedCampaigns
        .filter((c) => Number(c.campaign_year) === Number(y.year))
        .sort((a, b) => Number(a.round_number) - Number(b.round_number))
        .map((c) => ({
          campaign_id: Number(c.id),
          round_number: Number(c.round_number),
          round_label: String(c.round_label),
          code: String(c.code),
          name: String(c.name),
          status: String(c.round_status || c.status),
          is_active: Boolean(c.round_is_active),
          start_date: String(c.start_date),
          end_date: String(c.end_date),
          total_days: Number(c.total_days),
        })),
    }));

    const persistedActive = await getActiveCampaignPublicSummary(db);
    const defaultYear =
      years.find((y) => y.year === persistedActive.campaignYear) ||
      years.find((y) => y.is_default) ||
      years.find((y) => y.is_active) ||
      years[0];
    const defaultCampaign =
      (persistedActive.campaignId && enrichedCampaigns.find((c) => Number(c.id) === Number(persistedActive.campaignId))) ||
      enrichedCampaigns.find(
        (c) => Number(c.campaign_year) === Number(defaultYear?.year) && c.status === 'ACTIVE' && Number(c.round_number) === 1
      ) ||
      enrichedCampaigns.find((c) => Number(c.campaign_year) === Number(defaultYear?.year) && Number(c.round_number) === 1) ||
      enrichedCampaigns[0] ||
      null;

    res.json({
      campaigns: enrichedCampaigns,
      years,
      defaultCampaignId: defaultCampaign ? Number(defaultCampaign.id) : null,
      defaultYear: defaultYear ? Number(defaultYear.year) : null,
      activeSelection: persistedActive,
    });
  }));

  // Get & persist global active campaign year & round selection
  router.get('/active-selection', requirePermission('campaign:read'), asyncHandler(async (_req: Request, res: Response) => {
    const activeSelection = await getActiveCampaignPublicSummary(db);
    res.json({ activeSelection });
  }));

  router.put('/active-selection', requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { campaignId } = req.body ?? {};
    const cid = Number(campaignId);
    if (!cid) {
      res.status(400).json({ detail: 'Valid campaignId is required.' });
      return;
    }

    const row = await db.queryOne<{
      id: number;
      code: string;
      name: string;
      campaign_year: number;
      campaign_year_id: number | null;
      round_number: number;
      round_label: string | null;
    }>(
      `SELECT id, code, name, campaign_year, campaign_year_id, round_number, round_label FROM campaigns WHERE id = $1`,
      [cid]
    );
    if (!row) {
      res.status(404).json({ detail: 'Campaign not found.' });
      return;
    }

    const prevSelection = await getActiveCampaignPublicSummary(db);
    const now = new Date().toISOString();
    const payload = {
      campaignId: row.id,
      campaignYear: row.campaign_year,
      roundNumber: row.round_number,
      roundLabel: row.round_label || `Round ${row.round_number}`,
      code: row.code,
    };

    await db.transaction(async (tx) => {
      const existingSetting = await tx.queryOne<{ key: string }>(
        `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
      );
      if (existingSetting) {
        await tx.execute(
          `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
          [JSON.stringify(payload), actor.id, now]
        );
      } else {
        await tx.execute(
          `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
           VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
          [JSON.stringify(payload), 'Persisted global active campaign year and round selection', actor.id, now]
        );
      }

      await tx.execute(`UPDATE campaign_years SET is_default = 0, updated_at = $1`, [now]);
      await tx.execute(`UPDATE campaign_years SET is_default = 1, updated_at = $1 WHERE year = $2`, [
        now,
        row.campaign_year,
      ]);
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'ACTIVE_CAMPAIGN_SELECTION_UPDATED',
      entityType: 'campaigns',
      entityId: row.id,
      beforeState: prevSelection,
      afterState: payload,
      req,
    });

    const activeSelection = await getActiveCampaignPublicSummary(db);
    res.json({ ok: true, activeSelection });
  }));

  // List campaign years with Round 1 / Round 2 summaries
  router.get('/years', requireSettingVisible('campaignSettings'), requirePermission('campaign:read'), asyncHandler(async (_req: Request, res: Response) => {
    const years = await db.query<Record<string, unknown>>(
      `SELECT * FROM campaign_years ORDER BY year DESC`
    );
    const rounds = await db.query<Record<string, unknown>>(
      `SELECT cr.*, c.code, c.name, c.start_date, c.end_date, c.total_days, c.campaign_year,
              (SELECT COALESCE(SUM(ct.total_planned_target), 0) FROM campaign_targets ct WHERE ct.campaign_id = c.id AND ct.settlement_id IS NULL) AS total_planned_target,
              (SELECT COUNT(*) FROM daily_reports dr WHERE dr.campaign_id = c.id AND dr.settlement_id IS NULL) AS total_reports,
              (SELECT COUNT(*) FROM daily_reports dr WHERE dr.campaign_id = c.id AND dr.settlement_id IS NULL AND dr.status = 'APPROVED') AS approved_reports
       FROM campaign_rounds cr
       JOIN campaigns c ON c.id = cr.campaign_id
       ORDER BY cr.round_number ASC`
    );

    res.json({
      years: years.map((y) => ({
        ...y,
        year: Number(y.year),
        is_active: Boolean(y.is_active),
        is_default: Boolean(y.is_default),
        rounds: rounds
          .filter((r) => Number(r.campaign_year_id) === Number(y.id))
          .map((r) => ({
            ...r,
            round_number: Number(r.round_number),
            is_active: Boolean(r.is_active),
            total_planned_target: Number(r.total_planned_target || 0),
            total_reports: Number(r.total_reports || 0),
            approved_reports: Number(r.approved_reports || 0),
          })),
      })),
    });
  }));

  // Create a future or historical campaign year (auto-initializing Round 1 & Round 2)
  router.post('/years', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      year,
      name,
      status,
      isDefault,
      totalDays,
      targetDivisorDays,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      round1StartDate,
      round2StartDate,
    } = req.body ?? {};

    const yearNum = Number(year);
    if (!Number.isInteger(yearNum) || yearNum < 2020 || yearNum > 2100) {
      res.status(400).json({ detail: 'Valid integer campaign year (2020–2100) is required.' });
      return;
    }

    const exists = await db.queryOne<{ id: number }>(`SELECT id FROM campaign_years WHERE year = $1`, [yearNum]);
    if (exists) {
      res.status(409).json({ detail: `Campaign year ${yearNum} already exists.` });
      return;
    }

    const validStatus = ['PLANNED', 'ACTIVE', 'COMPLETED', 'ARCHIVED'].includes(String(status))
      ? (String(status) as 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED')
      : 'PLANNED';

    const created = await db.transaction(async (tx) => {
      const resCreated = await initializeYearAndRounds(tx, {
        year: yearNum,
        name: name ? String(name).trim() : `${yearNum} Polio SIA Campaign Year`,
        status: validStatus,
        isActive: validStatus !== 'ARCHIVED',
        isDefault: Boolean(isDefault),
        createdBy: actor.id,
        totalDays: totalDays ? Number(totalDays) : 6,
        targetDivisorDays: targetDivisorDays ? Number(targetDivisorDays) : 4,
        nopv2DosesPerVial: nopv2DosesPerVial ? Number(nopv2DosesPerVial) : 50,
        bopvDosesPerVial: bopvDosesPerVial ? Number(bopvDosesPerVial) : 20,
        round1StartDate: round1StartDate ? String(round1StartDate) : undefined,
        round2StartDate: round2StartDate ? String(round2StartDate) : undefined,
      });

      if (isDefault) {
        const now = new Date().toISOString();
        const r1 = await tx.queryOne<{ id: number; code: string; campaign_year: number; round_number: number; round_label: string | null }>(
          `SELECT id, code, campaign_year, round_number, round_label FROM campaigns WHERE id = $1`,
          [resCreated.round1CampaignId]
        );
        if (r1) {
          const selPayload = JSON.stringify({
            campaignId: r1.id,
            campaignYear: r1.campaign_year,
            roundNumber: r1.round_number,
            roundLabel: r1.round_label || `Round ${r1.round_number}`,
            code: r1.code,
          });
          const existingSel = await tx.queryOne<{ key: string }>(
            `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
          );
          if (existingSel) {
            await tx.execute(
              `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
              [selPayload, actor.id, now]
            );
          } else {
            await tx.execute(
              `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
               VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
              [selPayload, 'Persisted global active campaign year and round selection', actor.id, now]
            );
          }
        }
      }

      return resCreated;
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_YEAR_CREATED',
      entityType: 'campaign_years',
      entityId: created.campaignYearId,
      afterState: { year: yearNum, status: validStatus, isDefault: Boolean(isDefault), ...created },
      req,
    });

    if (validStatus === 'ACTIVE' || isDefault) {
      void sendEmailNotification(db, {
        eventKey: 'CAMPAIGN_YEAR_ACTIVATION',
        variables: {
          campaign_year: String(yearNum),
          campaign_round: 'Round 1',
        },
        dedupKey: `year_act:${created.campaignYearId}:${new Date().toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id,
      }).catch(() => undefined);
    }

    res.status(201).json({
      id: created.campaignYearId,
      year: yearNum,
      round1CampaignId: created.round1CampaignId,
      round2CampaignId: created.round2CampaignId,
    });
  }));

  // Update campaign year configuration (set default active year, activate/deactivate/archive year)
  router.patch('/years/:yearId', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const yearId = Number(req.params.yearId);
    const existing = await db.queryOne<Record<string, unknown>>(`SELECT * FROM campaign_years WHERE id = $1`, [yearId]);
    if (!existing) {
      res.status(404).json({ detail: 'Campaign year not found.' });
      return;
    }

    const { name, status, isActive, isDefault } = req.body ?? {};
    const now = new Date().toISOString();
    let syncedDefaultCampaignId: number | null = null;

    await db.transaction(async (tx) => {
      if (isDefault === true) {
        await tx.execute(`UPDATE campaign_years SET is_default = 0, updated_at = $1 WHERE id <> $2`, [now, yearId]);
      }
      await tx.execute(
        `UPDATE campaign_years SET
          name = COALESCE($1, name),
          status = COALESCE($2, status),
          is_active = COALESCE($3, is_active),
          is_default = COALESCE($4, is_default),
          updated_at = $5
         WHERE id = $6`,
        [
          name ? String(name).trim() : null,
          status && ['PLANNED', 'ACTIVE', 'COMPLETED', 'ARCHIVED'].includes(String(status)) ? String(status) : null,
          isActive != null ? (isActive ? 1 : 0) : isDefault === true ? 1 : null,
          isDefault != null ? (isDefault ? 1 : 0) : null,
          now,
          yearId,
        ]
      );

      if (isDefault === true) {
        const defaultRound = await tx.queryOne<{
          id: number;
          code: string;
          campaign_year: number;
          round_number: number;
          round_label: string | null;
        }>(
          `SELECT id, code, campaign_year, round_number, round_label
           FROM campaigns
           WHERE campaign_year = $1
           ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END ASC, round_number ASC, id ASC
           LIMIT 1`,
          [Number(existing.year)]
        );
        if (defaultRound) {
          syncedDefaultCampaignId = Number(defaultRound.id);
          const selPayload = JSON.stringify({
            campaignId: syncedDefaultCampaignId,
            campaignYear: Number(defaultRound.campaign_year),
            roundNumber: Number(defaultRound.round_number),
            roundLabel: defaultRound.round_label || `Round ${defaultRound.round_number}`,
            code: defaultRound.code,
          });
          const existingSel = await tx.queryOne<{ key: string }>(
            `SELECT key FROM system_settings WHERE key = 'active_campaign_selection'`
          );
          if (existingSel) {
            await tx.execute(
              `UPDATE system_settings SET value_json = $1, updated_by = $2, updated_at = $3 WHERE key = 'active_campaign_selection'`,
              [selPayload, actor.id, now]
            );
          } else {
            await tx.execute(
              `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
               VALUES ('active_campaign_selection', $1, $2, $3, $4)`,
              [selPayload, 'Persisted global active campaign year and round selection', actor.id, now]
            );
          }
        }
      }
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_YEAR_UPDATED',
      entityType: 'campaign_years',
      entityId: yearId,
      beforeState: existing,
      afterState: req.body,
      req,
    });

    if (status === 'ACTIVE' || isDefault === true || isActive === true) {
      void sendEmailNotification(db, {
        eventKey: 'CAMPAIGN_YEAR_ACTIVATION',
        variables: {
          campaign_year: String(existing.year),
          campaign_round: 'Round 1',
        },
        dedupKey: `year_act:${yearId}:${new Date().toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id,
      }).catch(() => undefined);
    }

    res.json({ ok: true, defaultCampaignId: syncedDefaultCampaignId });
  }));

  // Activate, deactivate, or configure a specific campaign round (Round 1 / Round 2)
  router.patch('/:id/round-status', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const cid = Number(req.params.id);
    const existing = await db.queryOne<Record<string, unknown>>(`SELECT * FROM campaigns WHERE id = $1`, [cid]);
    if (!existing) {
      res.status(404).json({ detail: 'Campaign round not found.' });
      return;
    }

    const { isActive, status, roundLabel, startDate, endDate } = req.body ?? {};
    const nextStatus =
      status && ['PLANNED', 'ACTIVE', 'COMPLETED', 'ARCHIVED'].includes(String(status))
        ? String(status)
        : isActive === true
          ? 'ACTIVE'
          : isActive === false
            ? 'ARCHIVED'
            : String(existing.status);
    const nextActive = isActive != null ? (isActive ? 1 : 0) : nextStatus === 'ARCHIVED' ? 0 : 1;
    const now = new Date().toISOString();

    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE campaigns SET
          status = $1,
          round_label = COALESCE($2, round_label),
          start_date = COALESCE($3, start_date),
          end_date = COALESCE($4, end_date),
          updated_at = $5
         WHERE id = $6`,
        [
          nextStatus,
          roundLabel ? String(roundLabel).trim() : null,
          startDate ? String(startDate) : null,
          endDate ? String(endDate) : null,
          now,
          cid,
        ]
      );

      await tx.execute(
        `UPDATE campaign_rounds SET
          is_active = $1,
          status = $2,
          round_label = COALESCE($3, round_label),
          updated_at = $4
         WHERE campaign_id = $5`,
        [nextActive, nextStatus, roundLabel ? String(roundLabel).trim() : null, now, cid]
      );
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_ROUND_STATUS_UPDATED',
      entityType: 'campaign_rounds',
      entityId: cid,
      beforeState: { status: existing.status, round_label: existing.round_label },
      afterState: { isActive: Boolean(nextActive), status: nextStatus, roundLabel, startDate, endDate },
      req,
    });

    if (nextActive === 1 && (nextStatus === 'ACTIVE' || isActive === true)) {
      void sendEmailNotification(db, {
        eventKey: 'CAMPAIGN_ROUND_ACTIVATION',
        variables: {
          campaign_year: String(existing.campaign_year),
          campaign_round: String(roundLabel || existing.round_label || `Round ${existing.round_number}`),
        },
        dedupKey: `round_act:${cid}:${new Date().toISOString().slice(0, 10)}`,
        triggeredByUserId: actor.id,
      }).catch(() => undefined);
    }

    res.json({ ok: true, status: nextStatus, isActive: Boolean(nextActive) });
  }));

  // Create future campaign with dynamic reporting days (linked cleanly to campaign_years & campaign_rounds)
  router.post('/', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      code,
      name,
      campaignYear,
      roundNumber,
      vaccinesUsed,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      totalDays,
      targetDivisorDays,
      include60120mInTotal,
      includeLostInWastage,
      wastageAlertThresholdPct,
      startDate,
      endDate,
      days,
    } = req.body ?? {};

    if (!code || !name || !campaignYear || !roundNumber || !startDate || !endDate) {
      res.status(400).json({ detail: 'code, name, campaignYear, roundNumber, startDate, and endDate are required.' });
      return;
    }

    const exists = await db.queryOne<{ id: number }>(`SELECT id FROM campaigns WHERE code = $1`, [String(code).trim()]);
    if (exists) {
      res.status(409).json({ detail: 'A campaign with this code already exists.' });
      return;
    }

    const totalDaysNum = Math.max(1, Number(totalDays || 6));
    const divisorNum = Math.max(1, Number(targetDivisorDays || 4));
    const yrNum = Number(campaignYear);
    const rndNum = Number(roundNumber);
    const rndLabel = `Round ${rndNum}`;

    const campaignId = await db.transaction(async (tx) => {
      let yrRow = await tx.queryOne<{ id: number }>(`SELECT id FROM campaign_years WHERE year = $1`, [yrNum]);
      let campaignYearId: number;
      if (!yrRow) {
        campaignYearId = await tx.insertReturningId(
          `INSERT INTO campaign_years (year, name, status, is_active, is_default, created_by)
           VALUES ($1, $2, 'PLANNED', 1, 0, $3)`,
          [yrNum, `${yrNum} Polio SIA Campaign Year`, actor.id]
        );
      } else {
        campaignYearId = Number(yrRow.id);
      }

      const cid = await tx.insertReturningId(
        `INSERT INTO campaigns (
          code, name, campaign_year, campaign_year_id, round_number, round_label, vaccines_used_json,
          nopv2_doses_per_vial, bopv_doses_per_vial, total_days, target_divisor_days,
          include_60_120m_in_total, include_lost_in_wastage, wastage_alert_threshold_pct,
          start_date, end_date, status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'PLANNED', $17)`,
        [
          String(code).trim(),
          String(name).trim(),
          yrNum,
          campaignYearId,
          rndNum,
          rndLabel,
          JSON.stringify(Array.isArray(vaccinesUsed) && vaccinesUsed.length ? vaccinesUsed : ['nOPV2', 'bOPV']),
          Math.max(1, Number(nopv2DosesPerVial || 50)),
          Math.max(1, Number(bopvDosesPerVial || 20)),
          totalDaysNum,
          divisorNum,
          include60120mInTotal ? 1 : 0,
          includeLostInWastage ? 1 : 0,
          Number(wastageAlertThresholdPct || 15),
          String(startDate),
          String(endDate),
          actor.id,
        ]
      );

      if (rndNum === 1 || rndNum === 2) {
        const roundLinkExists = await tx.queryOne<{ id: number }>(
          `SELECT id FROM campaign_rounds WHERE campaign_year_id = $1 AND round_number = $2`,
          [campaignYearId, rndNum]
        );
        if (!roundLinkExists) {
          await tx.execute(
            `INSERT INTO campaign_rounds (campaign_year_id, round_number, campaign_id, round_label, is_active, status)
             VALUES ($1, $2, $3, $4, 1, 'PLANNED')`,
            [campaignYearId, rndNum, cid, rndLabel]
          );
        }
      }

      if (Array.isArray(days) && days.length > 0) {
        for (const d of days) {
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
             VALUES ($1, $2, $3, $4, $5)`,
            [cid, Number(d.dayNumber), String(d.dayLabel), String(d.campaignDate), d.dayType === 'MOP_UP' ? 'MOP_UP' : 'REGULAR']
          );
        }
      } else {
        const start = new Date(`${startDate}T00:00:00Z`);
        for (let i = 1; i <= totalDaysNum; i++) {
          const dt = new Date(start.getTime() + (i - 1) * 86400000).toISOString().slice(0, 10);
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
             VALUES ($1, $2, $3, $4, $5)`,
            [cid, i, `Day ${i}`, dt, i <= divisorNum ? 'REGULAR' : 'MOP_UP']
          );
        }
      }

      // Initialize zeroed woreda targets for the new campaign
      await tx.execute(
        `INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target, created_by)
         SELECT $1, id, 0, $2 FROM woredas WHERE is_active = 1`,
        [cid, actor.id]
      );

      return cid;
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_CREATED',
      entityType: 'campaigns',
      entityId: campaignId,
      afterState: { code, name, campaignYear, roundNumber },
      req,
    });
    res.status(201).json({ id: campaignId });
  }));

  // Update campaign rules (doses/vial, target divisor, 60-120m scope, wastage formula, status)
  router.put('/:id', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const cid = Number(req.params.id);
    const existing = await db.queryOne(`SELECT * FROM campaigns WHERE id = $1`, [cid]);
    if (!existing) {
      res.status(404).json({ detail: 'Campaign not found.' });
      return;
    }

    const {
      name,
      nopv2DosesPerVial,
      bopvDosesPerVial,
      targetDivisorDays,
      include60120mInTotal,
      includeLostInWastage,
      wastageAlertThresholdPct,
      status,
    } = req.body ?? {};

    await db.execute(
      `UPDATE campaigns SET
        name = COALESCE($1, name),
        nopv2_doses_per_vial = COALESCE($2, nopv2_doses_per_vial),
        bopv_doses_per_vial = COALESCE($3, bopv_doses_per_vial),
        target_divisor_days = COALESCE($4, target_divisor_days),
        include_60_120m_in_total = COALESCE($5, include_60_120m_in_total),
        include_lost_in_wastage = COALESCE($6, include_lost_in_wastage),
        wastage_alert_threshold_pct = COALESCE($7, wastage_alert_threshold_pct),
        status = COALESCE($8, status),
        updated_at = $9
       WHERE id = $10`,
      [
        name ? String(name).trim() : null,
        nopv2DosesPerVial != null ? Math.max(1, Number(nopv2DosesPerVial)) : null,
        bopvDosesPerVial != null ? Math.max(1, Number(bopvDosesPerVial)) : null,
        targetDivisorDays != null ? Math.max(1, Number(targetDivisorDays)) : null,
        include60120mInTotal != null ? (include60120mInTotal ? 1 : 0) : null,
        includeLostInWastage != null ? (includeLostInWastage ? 1 : 0) : null,
        wastageAlertThresholdPct != null ? Number(wastageAlertThresholdPct) : null,
        status || null,
        new Date().toISOString(),
        cid,
      ]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_UPDATED',
      entityType: 'campaigns',
      entityId: cid,
      beforeState: existing,
      afterState: req.body,
      req,
    });
    res.json({ ok: true });
  }));

  // Configure reporting days for a campaign (add/update/lock/unlock)
  router.put('/:id/days', requireSettingVisible('campaignSettings'), requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const cid = Number(req.params.id);
    const { days } = req.body ?? {};
    if (!Array.isArray(days) || days.length === 0) {
      res.status(400).json({ detail: 'days array is required.' });
      return;
    }

    await db.transaction(async (tx) => {
      for (const d of days) {
        if (d.id) {
          await tx.execute(
            `UPDATE campaign_days SET day_label = $1, campaign_date = $2, day_type = $3, is_locked = $4 WHERE id = $5 AND campaign_id = $6`,
            [String(d.dayLabel), String(d.campaignDate), d.dayType === 'MOP_UP' ? 'MOP_UP' : 'REGULAR', d.isLocked ? 1 : 0, Number(d.id), cid]
          );
        } else {
          await tx.execute(
            `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type, is_locked)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [cid, Number(d.dayNumber), String(d.dayLabel), String(d.campaignDate), d.dayType === 'MOP_UP' ? 'MOP_UP' : 'REGULAR', d.isLocked ? 1 : 0]
          );
        }
      }
      await tx.execute(`UPDATE campaigns SET total_days = $1, updated_at = $2 WHERE id = $3`, [
        days.length,
        new Date().toISOString(),
        cid,
      ]);
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'CAMPAIGN_DAYS_CONFIGURED',
      entityType: 'campaign_days',
      entityId: cid,
      afterState: { days },
      req,
    });
    res.json({ ok: true });
  }));

  // Get & update campaign targets (scoped by user geography)
  router.get('/:id/targets', requireSettingVisible('campaignSettings'), requirePermission('campaign:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const cid = Number(req.params.id);
    const campaign = await db.queryOne<{ target_divisor_days: number }>(
      `SELECT target_divisor_days FROM campaigns WHERE id = $1`,
      [cid]
    );
    if (!campaign) {
      res.status(404).json({ detail: 'Campaign not found.' });
      return;
    }

    const scope = buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id');
    const targets = await db.query(
      `SELECT ct.id, ct.campaign_id, ct.woreda_id, ct.settlement_id, ct.total_planned_target,
              ct.target_0_11m, ct.target_12_59m, ct.target_60_120m, ct.daily_target_override,
              w.name AS woreda_name, z.name AS zone_name, z.id AS zone_id, s.name AS settlement_name
       FROM campaign_targets ct
       JOIN woredas w ON w.id = ct.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = ct.settlement_id
       WHERE ct.campaign_id = $1 AND ${scope.sql}
       ORDER BY z.name, w.name, s.name`,
      [cid, ...scope.params]
    );

    res.json({
      targetDivisorDays: campaign.target_divisor_days,
      targets: targets.map((t) => ({
        ...t,
        computed_daily_target:
          t.daily_target_override != null
            ? Number(t.daily_target_override)
            : Number((Number(t.total_planned_target) / Math.max(1, Number(campaign.target_divisor_days))).toFixed(2)),
      })),
    });
  }));

  router.put('/:id/targets', requireSettingVisible('campaignSettings'), requirePermission('target:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const cid = Number(req.params.id);
    const { items } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ detail: 'items array is required.' });
      return;
    }

    for (const item of items) {
      const woredaId = Number(item.woredaId);
      if (!(await canAccessWoreda(db, actor, woredaId))) {
        res.status(403).json({ detail: `Geographical access denied for woredaId=${woredaId}` });
        return;
      }
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      for (const item of items) {
        const woredaId = Number(item.woredaId);
        const settlementId = item.settlementId ? Number(item.settlementId) : null;
        const total = Math.max(0, Number(item.totalPlannedTarget || 0));
        const existing = settlementId
          ? await tx.queryOne<{ id: number }>(
              `SELECT id FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id = $3`,
              [cid, woredaId, settlementId]
            )
          : await tx.queryOne<{ id: number }>(
              `SELECT id FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id IS NULL`,
              [cid, woredaId]
            );

        if (existing) {
          await tx.execute(
            `UPDATE campaign_targets SET
              total_planned_target = $1,
              target_0_11m = $2,
              target_12_59m = $3,
              target_60_120m = $4,
              daily_target_override = $5,
              updated_at = $6
             WHERE id = $7`,
            [
              total,
              item.target0_11m ?? null,
              item.target12_59m ?? null,
              item.target60_120m ?? null,
              item.dailyTargetOverride ?? null,
              now,
              existing.id,
            ]
          );
        } else {
          await tx.execute(
            `INSERT INTO campaign_targets (
              campaign_id, woreda_id, settlement_id, total_planned_target,
              target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              cid,
              woredaId,
              settlementId,
              total,
              item.target0_11m ?? null,
              item.target12_59m ?? null,
              item.target60_120m ?? null,
              item.dailyTargetOverride ?? null,
              actor.id,
              now,
            ]
          );
        }
      }
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'TARGETS_UPDATED',
      entityType: 'campaign_targets',
      entityId: cid,
      afterState: { count: items.length },
      req,
    });
    res.json({ ok: true, updated: items.length });
  }));

  return router;
}
