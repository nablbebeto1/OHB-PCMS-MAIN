import type { DbClient } from './client.ts';

export interface InitializeYearOptions {
  year: number;
  name?: string;
  status?: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  isActive?: boolean;
  isDefault?: boolean;
  createdBy?: number | null;
  totalDays?: number;
  targetDivisorDays?: number;
  nopv2DosesPerVial?: number;
  bopvDosesPerVial?: number;
  round1StartDate?: string;
  round2StartDate?: string;
}

function addDaysIso(startIso: string, deltaDays: number): string {
  const d = new Date(`${startIso}T00:00:00Z`);
  return new Date(d.getTime() + deltaDays * 86400000).toISOString().slice(0, 10);
}

export async function initializeYearAndRounds(
  tx: DbClient,
  opts: InitializeYearOptions
): Promise<{
  campaignYearId: number;
  round1CampaignId: number;
  round2CampaignId: number;
}> {
  const yearNum = Number(opts.year);
  const yearName = (opts.name || `${yearNum} Polio SIA Campaign Year`).trim();
  const yearStatus = opts.status || 'PLANNED';
  const isActive = opts.isActive !== false ? 1 : 0;
  const isDefault = opts.isDefault ? 1 : 0;
  const totalDays = Math.max(1, Number(opts.totalDays || 6));
  const divisorDays = Math.max(1, Number(opts.targetDivisorDays || 4));
  const nopv2Doses = Math.max(1, Number(opts.nopv2DosesPerVial || 50));
  const bopvDoses = Math.max(1, Number(opts.bopvDosesPerVial || 20));
  const createdBy = opts.createdBy ?? null;

  if (isDefault === 1) {
    await tx.execute(`UPDATE campaign_years SET is_default = 0 WHERE year <> $1`, [yearNum]);
  }

  let yearRow = await tx.queryOne<{ id: number }>(
    `SELECT id FROM campaign_years WHERE year = $1`,
    [yearNum]
  );

  let campaignYearId: number;
  if (!yearRow) {
    campaignYearId = await tx.insertReturningId(
      `INSERT INTO campaign_years (year, name, status, is_active, is_default, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [yearNum, yearName, yearStatus, isActive, isDefault, createdBy]
    );
  } else {
    campaignYearId = Number(yearRow.id);
    if (isDefault === 1) {
      await tx.execute(
        `UPDATE campaign_years SET is_default = 1, is_active = 1, updated_at = $1 WHERE id = $2`,
        [new Date().toISOString(), campaignYearId]
      );
    }
  }

  // Find a template campaign for cloning baseline 621 security settlements if any exist
  const templateCampaign = await tx.queryOne<{ id: number }>(
    `SELECT campaign_id AS id FROM security_affected_areas GROUP BY campaign_id ORDER BY COUNT(*) DESC, campaign_id ASC LIMIT 1`
  );

  const ensureRound = async (roundNumber: 1 | 2): Promise<number> => {
    const existingRoundLink = await tx.queryOne<{ campaign_id: number }>(
      `SELECT campaign_id FROM campaign_rounds WHERE campaign_year_id = $1 AND round_number = $2`,
      [campaignYearId, roundNumber]
    );
    if (existingRoundLink) {
      return Number(existingRoundLink.campaign_id);
    }

    const roundLabel = `Round ${roundNumber}`;
    let existingCampaign = await tx.queryOne<{ id: number; status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED' }>(
      `SELECT id, status FROM campaigns WHERE campaign_year = $1 AND round_number = $2 ORDER BY id ASC LIMIT 1`,
      [yearNum, roundNumber]
    );

    let campaignId: number;
    let roundStatus: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED' =
      roundNumber === 1 && yearStatus === 'ACTIVE' ? 'ACTIVE' : yearStatus;

    if (existingCampaign) {
      campaignId = Number(existingCampaign.id);
      roundStatus = existingCampaign.status || roundStatus;
      await tx.execute(
        `UPDATE campaigns SET campaign_year_id = $1, round_label = COALESCE(round_label, $2) WHERE id = $3`,
        [campaignYearId, roundLabel, campaignId]
      );
    } else {
      const startIso =
        roundNumber === 1
          ? opts.round1StartDate || `${yearNum}-03-01`
          : opts.round2StartDate || `${yearNum}-09-01`;
      const endIso = addDaysIso(startIso, totalDays - 1);
      const code = `${yearNum}-R${roundNumber}-NOPV2-BOPV`;
      const cname = `${yearNum} ${roundLabel} nOPV2 and bOPV Co-administration`;

      campaignId = await tx.insertReturningId(
        `INSERT INTO campaigns (
          code, name, campaign_year, campaign_year_id, round_number, round_label,
          vaccines_used_json, nopv2_doses_per_vial, bopv_doses_per_vial,
          total_days, target_divisor_days, include_60_120m_in_total,
          include_lost_in_wastage, wastage_alert_threshold_pct,
          start_date, end_date, status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, '["nOPV2","bOPV"]', $7, $8, $9, $10, 0, 0, 15.0, $11, $12, $13, $14)`,
        [
          code,
          cname,
          yearNum,
          campaignYearId,
          roundNumber,
          roundLabel,
          nopv2Doses,
          bopvDoses,
          totalDays,
          divisorDays,
          startIso,
          endIso,
          roundStatus,
          createdBy,
        ]
      );

      for (let d = 1; d <= totalDays; d++) {
        await tx.execute(
          `INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
           VALUES ($1, $2, $3, $4, $5)`,
          [campaignId, d, `Day ${d}`, addDaysIso(startIso, d - 1), d <= divisorDays ? 'REGULAR' : 'MOP_UP']
        );
      }

      // Initialize zeroed targets for all active NEW_OROMIA administrative units (with optional legacy woreda_id reference if mapped)
      await tx.execute(
        `INSERT INTO campaign_targets (campaign_id, structure_code, administrative_unit_id, woreda_id, total_planned_target, created_by)
         SELECT $1, 'NEW_OROMIA', u.id, m.old_woreda_id, 0, $2
         FROM administrative_structure_units u
         JOIN administrative_structures s ON s.id = u.structure_id
         LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id AND m.mapping_status = 'CONFIRMED'
         WHERE s.code = 'NEW_OROMIA' AND u.is_active = 1
           AND NOT EXISTS (
             SELECT 1 FROM campaign_targets ct
             WHERE ct.campaign_id = $1 AND ct.structure_code = 'NEW_OROMIA' AND ct.administrative_unit_id = u.id AND ct.settlement_id IS NULL
           )`,
        [campaignId, createdBy]
      );

      // Clone baseline security-affected settlement register for independent round tracking (linked to NEW_OROMIA where mapped)
      if (templateCampaign && templateCampaign.id !== campaignId) {
        await tx.execute(
          `INSERT INTO security_affected_areas (
            campaign_id, structure_code, administrative_unit_id, woreda_id, settlement_id, source_sn,
            security_classification, accessibility_status, unreached_population,
            sub_zone_note, operational_remarks
          )
          SELECT $1, 'NEW_OROMIA', m.new_unit_id, saa.woreda_id, saa.settlement_id, saa.source_sn,
                 saa.security_classification, 'UNDER_ASSESSMENT', 0,
                 saa.sub_zone_note, 'Initialized security-affected settlement register for round.'
          FROM security_affected_areas saa
          LEFT JOIN administrative_unit_mappings m ON m.old_woreda_id = saa.woreda_id AND m.mapping_status = 'CONFIRMED'
          WHERE saa.campaign_id = $2
            AND saa.settlement_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM security_affected_areas ex
              WHERE ex.campaign_id = $1 AND ex.settlement_id = saa.settlement_id
            )`,
          [campaignId, templateCampaign.id]
        );
      }
    }

    await tx.execute(
      `INSERT INTO campaign_rounds (campaign_year_id, round_number, campaign_id, round_label, is_active, status)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        campaignYearId,
        roundNumber,
        campaignId,
        roundLabel,
        roundStatus === 'ARCHIVED' ? 0 : 1,
        roundStatus,
      ]
    );

    return campaignId;
  };

  const round1CampaignId = await ensureRound(1);
  const round2CampaignId = await ensureRound(2);

  return { campaignYearId, round1CampaignId, round2CampaignId };
}

/**
 * Idempotent migration & backfill executed at server startup so existing databases
 * gain campaign_years and Round 1 / Round 2 links without altering existing records.
 */
export async function syncExistingCampaignYearsAndRounds(db: DbClient): Promise<void> {
  const existingCampaigns = await db.query<{
    id: number;
    campaign_year: number;
    status: string;
  }>(`SELECT id, campaign_year, status FROM campaigns ORDER BY campaign_year ASC, round_number ASC, id ASC`);

  if (existingCampaigns.length === 0) return;

  const hasDefaultYear = await db.queryOne<{ id: number }>(
    `SELECT id FROM campaign_years WHERE is_default = 1 LIMIT 1`
  );

  const distinctYears = Array.from(new Set(existingCampaigns.map((c) => Number(c.campaign_year))));
  // Pick active campaign's year as default if none set yet
  const activeCampaign = existingCampaigns.find((c) => c.status === 'ACTIVE') || existingCampaigns[0];
  const defaultYearNum = Number(activeCampaign.campaign_year);

  await db.transaction(async (tx) => {
    for (const yr of distinctYears) {
      const hasActive = existingCampaigns.some((c) => Number(c.campaign_year) === yr && c.status === 'ACTIVE');
      await initializeYearAndRounds(tx, {
        year: yr,
        name: `${yr} Polio SIA Campaign Year`,
        status: hasActive ? 'ACTIVE' : 'PLANNED',
        isActive: true,
        isDefault: !hasDefaultYear && yr === defaultYearNum,
      });
    }
  });
}
