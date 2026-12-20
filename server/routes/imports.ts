import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import ExcelJS from 'exceljs';
import multer from 'multer';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import {
  parseCsvRecords,
  resolveCanonicalWoredaName,
  resolveCanonicalZoneName,
} from '../utils/csv.ts';
import { sha256Hex } from '../utils/security.ts';
import { REPORT_CATALOG, handleStructuredExport } from './exportReports.ts';
import { computeWastageRatePct } from './reports.ts';
import { sendEmailNotification } from '../services/emailService.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

const maxUploadMb = Math.max(1, Number(process.env.MAX_UPLOAD_SIZE_MB || 25));
const uploadDir = path.resolve(process.cwd(), process.env.UPLOAD_DIR || './uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUploadMb * 1024 * 1024 },
});

interface ParsedRow {
  rowNumber: number;
  worksheet: string;
  raw: Record<string, string>;
}

interface StagingBatch {
  batchId: number;
  fileName: string;
  campaignId: number;
  sheets: string[];
  columns: string[];
  rows: ParsedRow[];
}

// Ephemeral in-memory staging map keyed by batchId for the interactive 10-step wizard
const stagedUploads = new Map<number, StagingBatch>();

function cellText(val: ExcelJS.CellValue): string {
  if (val == null) return '';
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return String(val.result);
    if ('formula' in val) return `=${val.formula}`;
    if ('text' in val && val.text !== undefined) return String(val.text);
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text).join('');
    }
  }
  return String(val);
}

function toInt(v: string | undefined): number {
  if (!v) return 0;
  const s = v.trim();
  if (!s || s.startsWith('=') || s.includes('#REF!') || s.includes('#DIV/0!')) return 0;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

export function createImportsRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('importExport'));

  // Step 9: Import History
  router.get('/history', requirePermission('import_export:read'), asyncHandler(async (_req: Request, res: Response) => {
    const batches = await db.query(
      `SELECT ib.*, u.full_name AS uploaded_by_name, ru.full_name AS rolled_back_by_name, c.name AS campaign_name
       FROM import_batches ib
       LEFT JOIN users u ON u.id = ib.uploaded_by
       LEFT JOIN users ru ON ru.id = ib.rolled_back_by
       LEFT JOIN campaigns c ON c.id = ib.campaign_id
       ORDER BY ib.created_at DESC, ib.id DESC
       LIMIT 100`
    );
    res.json({
      batches: batches.map((b) => ({
        ...b,
        validation_summary: JSON.parse(String(b.validation_summary_json || '{}')),
        mapping: JSON.parse(String(b.mapping_json || '{}')),
      })),
    });
  }));

  // Steps 1–3: File Upload -> Worksheet/Section Identification -> Data Preview
  router.post('/upload', requirePermission('import_export:import'), upload.single('file'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const file = req.file;
    let campaignId: number;
    try {
      campaignId = await resolveActiveCampaignId(db, req.body?.campaignId);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'No active campaign configured.' });
      return;
    }
    if (!file) {
      res.status(400).json({ detail: 'No CSV or Excel (.xlsx) file provided.' });
      return;
    }

    const ext = file.originalname.toLowerCase().split('.').pop();
    const parsedRows: ParsedRow[] = [];
    const sheetsSet = new Set<string>();
    const colsSet = new Set<string>();

    try {
      if (ext === 'csv') {
        const text = file.buffer.toString('utf-8');
        const records = parseCsvRecords(text);
        records.forEach((rec, idx) => {
          const sheet = rec.worksheet_name?.trim() || 'CSV_Default';
          sheetsSet.add(sheet);
          Object.keys(rec).forEach((k) => colsSet.add(k));
          parsedRows.push({
            rowNumber: Number(rec.source_row_number || idx + 2),
            worksheet: sheet,
            raw: rec,
          });
        });
      } else if (ext === 'xlsx') {
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
        wb.eachSheet((ws) => {
          sheetsSet.add(ws.name);
          const colLetters: string[] = [];
          const maxCols = Math.min(ws.columnCount || 57, 65);
          for (let c = 1; c <= maxCols; c++) {
            const colName = `column_${ws.getColumn(c).letter}`;
            colLetters.push(colName);
            colsSet.add(colName);
          }
          ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            const raw: Record<string, string> = {
              worksheet_name: ws.name,
              source_row_number: String(rowNumber),
            };
            for (let c = 1; c <= maxCols; c++) {
              raw[`column_${ws.getColumn(c).letter}`] = cellText(row.getCell(c).value);
            }
            parsedRows.push({ rowNumber, worksheet: ws.name, raw });
          });
        });
      } else {
        res.status(400).json({ detail: 'Unsupported file extension. Upload .csv or .xlsx files only.' });
        return;
      }
    } catch (err) {
      void sendEmailNotification(db, {
        eventKey: 'DATA_UPLOAD_FAILURE',
        variables: {
          file_name: file.originalname,
          error_summary: (err as Error).message,
        },
        triggeredByUserId: user.id,
      }).catch(() => undefined);
      res.status(400).json({ detail: `Failed to parse uploaded file: ${(err as Error).message}` });
      return;
    }

    const checksum = sha256Hex(file.buffer);
    const batchId = await db.insertReturningId(
      `INSERT INTO import_batches (
        campaign_id, uploaded_by, file_name, file_checksum_sha256, import_type, status, total_rows
      ) VALUES ($1, $2, $3, $4, 'WORKBOOK_UPLOAD', 'PENDING', $5)`,
      [campaignId, user.id, file.originalname, checksum, parsedRows.length]
    );

    const sheets = Array.from(sheetsSet);
    const columns = Array.from(colsSet);
    stagedUploads.set(batchId, {
      batchId,
      fileName: file.originalname,
      campaignId,
      sheets,
      columns,
      rows: parsedRows,
    });

    const sheetStats = sheets.map((s) => {
      const sRows = parsedRows.filter((r) => r.worksheet === s);
      return {
        worksheet: s,
        rowCount: sRows.length,
        previewRows: sRows.slice(0, 12).map((r) => ({ rowNumber: r.rowNumber, ...r.raw })),
      };
    });

    res.status(201).json({
      batchId,
      fileName: file.originalname,
      totalRows: parsedRows.length,
      sheets: sheetStats,
      columns,
      defaultMapping: {
        zoneCol: 'column_C',
        woredaCol: 'column_D',
        regionCol: 'column_B',
        targetCol: 'column_F',
        age0_11VaccCol: 'column_H',
        age0_11UnvaccCol: 'column_I',
        age12_59VaccCol: 'column_J',
        age12_59UnvaccCol: 'column_K',
        age60_120VaccCol: 'column_L',
        age60_120UnvaccCol: 'column_M',
        nopv2RecCol: 'column_Q',
        nopv2UsedCol: 'column_R',
        nopv2PartCol: 'column_S',
        nopv2RetGoodCol: 'column_T',
        nopv2BrokenCol: 'column_U',
        nopv2BadVvmCol: 'column_V',
        nopv2LostCol: 'column_W',
        bopvRecCol: 'column_Y',
        bopvUsedCol: 'column_Z',
        bopvPartCol: 'column_AA',
        bopvRetGoodCol: 'column_AB',
        bopvBrokenCol: 'column_AC',
        bopvBadVvmCol: 'column_AD',
        bopvLostCol: 'column_AE',
        afpCol: 'column_AG',
        aefiCol: 'column_AH',
        hhVisitedCol: 'column_AI',
        groupDiscCol: 'column_AJ',
        homeIpcCol: 'column_AK',
        zdIdCol: 'column_AL',
        zdVaccCol: 'column_AM',
        uvIdCol: 'column_AN',
        uvVaccCol: 'column_AO',
        teamsPlannedCol: 'column_AP',
        teamsReportedCol: 'column_AQ',
        remarksCol: 'column_AR',
      },
    });
  }));

  // Steps 4–7: Column Mapping -> Validation -> Duplicate Detection -> Error Reporting
  router.post('/:batchId/validate', requirePermission('import_export:import'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const batchId = Number(req.params.batchId);
    const staged = stagedUploads.get(batchId);
    if (!staged) {
      res.status(404).json({ detail: 'Staged upload expired or not found. Please upload the file again.' });
      return;
    }

    const { selectedWorksheets, mapping } = req.body ?? {};
    const wsFilter = new Set<string>(
      Array.isArray(selectedWorksheets) && selectedWorksheets.length > 0
        ? selectedWorksheets.map(String)
        : ['Day1', 'Day2', 'Day3', 'Day4', 'Day5', 'Day6']
    );

    const woredas = await db.query<{ id: number; name: string; zone_id: number; zone_name: string }>(
      `SELECT w.id, w.name, z.id AS zone_id, z.name AS zone_name FROM woredas w JOIN zones z ON z.id = w.zone_id`
    );
    const woredaLookup = new Map<string, { id: number; name: string; zoneName: string }>();
    for (const w of woredas) {
      woredaLookup.set(`${w.zone_name.toLowerCase()}::${w.name.toLowerCase()}`, {
        id: w.id,
        name: w.name,
        zoneName: w.zone_name,
      });
    }

    const zoneCol = mapping?.zoneCol || 'column_C';
    const woredaCol = mapping?.woredaCol || 'column_D';
    const errors: Array<{ worksheet: string; rowNumber: number; code: string; message: string }> = [];
    const duplicates: Array<{ worksheet: string; rowNumber: number; zone: string; woreda: string }> = [];
    const validPreview: Array<{ worksheet: string; rowNumber: number; zone: string; woreda: string; woredaId: number; total0_59m: number }> = [];

    const seenPerSheet = new Set<string>();
    for (const row of staged.rows) {
      if (!wsFilter.has(row.worksheet)) continue;
      if (row.worksheet === 'Summary') {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: 'SUMMARY_SHEET_SKIPPED',
          message: 'Summary worksheet contains computed rollups/#REF! formulas and cannot be imported directly.',
        });
        continue;
      }

      const rawZone = (row.raw[zoneCol] || '').trim();
      const rawWoreda = (row.raw[woredaCol] || '').trim();

      // Skip header rows 1..4 and totals row 266
      if (row.rowNumber <= 4 || rawZone === '' || rawWoreda === '' || /totals/i.test(row.raw.column_B || '')) {
        continue;
      }

      // Check for spreadsheet #REF! or #DIV/0! inside cells
      const brokenFormulaCols = Object.entries(row.raw)
        .filter(([, v]) => typeof v === 'string' && (v.includes('#REF!') || v.includes('#DIV/0!')))
        .map(([k]) => k);
      if (brokenFormulaCols.length > 0) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: 'BROKEN_FORMULA',
          message: `Broken formula token (#REF! / #DIV/0!) in ${brokenFormulaCols.join(', ')}`,
        });
      }

      const canonZone = resolveCanonicalZoneName(rawZone);
      const canonWoreda = resolveCanonicalWoredaName(rawWoreda);
      const wMatch = woredaLookup.get(`${canonZone.toLowerCase()}::${canonWoreda.toLowerCase()}`);

      if (!wMatch) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: 'UNKNOWN_GEOGRAPHY',
          message: `Unrecognized Zone/Woreda "${rawZone} / ${rawWoreda}"`,
        });
        continue;
      }

      if (!(await canAccessWoreda(db, user, wMatch.id))) {
        errors.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          code: 'GEO_SCOPE_DENIED',
          message: `You are not authorized to import data for ${canonZone} / ${canonWoreda}.`,
        });
        continue;
      }

      const dupKey = `${row.worksheet}::${wMatch.id}`;
      if (seenPerSheet.has(dupKey)) {
        duplicates.push({
          worksheet: row.worksheet,
          rowNumber: row.rowNumber,
          zone: canonZone,
          woreda: canonWoreda,
        });
        continue;
      }
      seenPerSheet.add(dupKey);

      const t059 =
        toInt(row.raw[mapping?.age0_11VaccCol || 'column_H']) +
        toInt(row.raw[mapping?.age0_11UnvaccCol || 'column_I']) +
        toInt(row.raw[mapping?.age12_59VaccCol || 'column_J']) +
        toInt(row.raw[mapping?.age12_59UnvaccCol || 'column_K']);

      validPreview.push({
        worksheet: row.worksheet,
        rowNumber: row.rowNumber,
        zone: canonZone,
        woreda: canonWoreda,
        woredaId: wMatch.id,
        total0_59m: t059,
      });
    }

    await db.execute(
      `UPDATE import_batches SET
        status = 'VALIDATED', valid_rows = $1, error_rows = $2, duplicate_rows = $3,
        mapping_json = $4, validation_summary_json = $5
       WHERE id = $6`,
      [
        validPreview.length,
        errors.length,
        duplicates.length,
        JSON.stringify(mapping || {}),
        JSON.stringify({ errors: errors.slice(0, 100), duplicates }),
        batchId,
      ]
    );

    if (errors.length > 0) {
      void sendEmailNotification(db, {
        eventKey: 'DATA_UPLOAD_FAILURE',
        variables: {
          file_name: staged.fileName,
          error_summary: `${errors.length} validation error(s), ${duplicates.length} duplicate row(s). First error: ${errors[0].message}`,
        },
        dedupKey: `upload_val_err:${batchId}`,
        triggeredByUserId: user.id,
      }).catch(() => undefined);
    }

    res.json({
      batchId,
      validCount: validPreview.length,
      errorCount: errors.length,
      duplicateCount: duplicates.length,
      errors,
      duplicates,
      validPreview: validPreview.slice(0, 40),
    });
  }));

  // Step 8: Authorized Import Confirmation (never silently discards invalid rows — requires skipInvalid flag or clean rows)
  router.post('/:batchId/confirm', requirePermission('import_export:import'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const batchId = Number(req.params.batchId);
    const staged = stagedUploads.get(batchId);
    if (!staged) {
      res.status(404).json({ detail: 'Staged batch not found or already finalized.' });
      return;
    }

    const { selectedWorksheets, mapping, allowPartialWithErrors } = req.body ?? {};
    const wsFilter = new Set<string>(
      Array.isArray(selectedWorksheets) && selectedWorksheets.length > 0
        ? selectedWorksheets.map(String)
        : ['Day1', 'Day2', 'Day3', 'Day4', 'Day5', 'Day6']
    );

    const batchRow = await db.queryOne<{ error_rows: number; duplicate_rows: number }>(
      `SELECT error_rows, duplicate_rows FROM import_batches WHERE id = $1`,
      [batchId]
    );
    if ((Number(batchRow?.error_rows || 0) > 0 || Number(batchRow?.duplicate_rows || 0) > 0) && !allowPartialWithErrors) {
      res.status(409).json({
        detail: 'Validation found errors or duplicate rows. Review the error report and explicitly confirm partial import if intended.',
      });
      return;
    }

    const campaign = await db.queryOne<{
      id: number;
      nopv2_doses_per_vial: number;
      bopv_doses_per_vial: number;
      include_60_120m_in_total: number;
      include_lost_in_wastage: number;
    }>(`SELECT * FROM campaigns WHERE id = $1`, [staged.campaignId]);
    if (!campaign) {
      res.status(404).json({ detail: 'Target campaign not found.' });
      return;
    }

    const days = await db.query<{ id: number; day_number: number; campaign_date: string }>(
      `SELECT id, day_number, campaign_date FROM campaign_days WHERE campaign_id = $1`,
      [campaign.id]
    );
    const dayByNumber = new Map(days.map((d) => [d.day_number, d]));

    const woredas = await db.query<{ id: number; name: string; zone_name: string }>(
      `SELECT w.id, w.name, z.name AS zone_name FROM woredas w JOIN zones z ON z.id = w.zone_id`
    );
    const woredaLookup = new Map<string, number>();
    for (const w of woredas) {
      woredaLookup.set(`${w.zone_name.toLowerCase()}::${w.name.toLowerCase()}`, w.id);
    }

    const m = mapping || {};
    const zoneCol = m.zoneCol || 'column_C';
    const woredaCol = m.woredaCol || 'column_D';
    const seenKeys = new Set<string>();
    let importedCount = 0;
    const now = new Date().toISOString();

    await db.transaction(async (tx) => {
      for (const row of staged.rows) {
        if (!wsFilter.has(row.worksheet) || row.worksheet === 'Summary') continue;
        const dayMatch = row.worksheet.match(/day\s*(\d+)/i);
        const dayNum = dayMatch ? Number(dayMatch[1]) : 1;
        const cDay = dayByNumber.get(dayNum);
        if (!cDay) continue;

        const rawZone = (row.raw[zoneCol] || '').trim();
        const rawWoreda = (row.raw[woredaCol] || '').trim();
        if (row.rowNumber <= 4 || !rawZone || !rawWoreda || /totals/i.test(row.raw.column_B || '')) continue;

        const wId = woredaLookup.get(
          `${resolveCanonicalZoneName(rawZone).toLowerCase()}::${resolveCanonicalWoredaName(rawWoreda).toLowerCase()}`
        );
        if (!wId) continue;
        if (!(await canAccessWoreda(db, user, wId))) continue;

        const key = `${cDay.id}::${wId}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const targetVal = toInt(row.raw[m.targetCol || 'column_F']);
        if (targetVal > 0) {
          await tx.execute(
            `UPDATE campaign_targets SET total_planned_target = $1, updated_at = $2 WHERE campaign_id = $3 AND woreda_id = $4 AND settlement_id IS NULL`,
            [targetVal, now, campaign.id, wId]
          );
        }

        const existingReport = await tx.queryOne<{ id: number; is_locked: number }>(
          `SELECT id, is_locked FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL`,
          [campaign.id, cDay.id, wId]
        );
        if (existingReport?.is_locked) continue;

        let reportId = existingReport?.id;
        if (!reportId) {
          reportId = await tx.insertReturningId(
            `INSERT INTO daily_reports (
              campaign_id, campaign_day_id, woreda_id, report_scope, status, remarks, import_batch_id, created_by, updated_at
            ) VALUES ($1, $2, $3, 'WOREDA', 'DRAFT', $4, $5, $6, $7)`,
            [campaign.id, cDay.id, wId, row.raw[m.remarksCol || 'column_AR'] || null, batchId, user.id, now]
          );
        }

        const a0v = toInt(row.raw[m.age0_11VaccCol || 'column_H']);
        const a0u = toInt(row.raw[m.age0_11UnvaccCol || 'column_I']);
        const a12v = toInt(row.raw[m.age12_59VaccCol || 'column_J']);
        const a12u = toInt(row.raw[m.age12_59UnvaccCol || 'column_K']);
        const a60v = toInt(row.raw[m.age60_120VaccCol || 'column_L']);
        const a60u = toInt(row.raw[m.age60_120UnvaccCol || 'column_M']);
        const adminDoses = campaign.include_60_120m_in_total ? a0v + a0u + a12v + a12u + a60v + a60u : a0v + a0u + a12v + a12u;

        await tx.execute(`DELETE FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO vaccination_records (
            daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
            age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
            age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [reportId, a0v, a0u, a12v, a12u, a60v, a60u, now]
        );

        await tx.execute(`DELETE FROM vaccine_inventory WHERE daily_report_id = $1`, [reportId]);
        for (const [vType, dPerVial, rec, used, part, retG, brk, bad, lost] of [
          [
            'nOPV2',
            campaign.nopv2_doses_per_vial,
            toInt(row.raw[m.nopv2RecCol || 'column_Q']),
            toInt(row.raw[m.nopv2UsedCol || 'column_R']),
            toInt(row.raw[m.nopv2PartCol || 'column_S']),
            toInt(row.raw[m.nopv2RetGoodCol || 'column_T']),
            toInt(row.raw[m.nopv2BrokenCol || 'column_U']),
            toInt(row.raw[m.nopv2BadVvmCol || 'column_V']),
            toInt(row.raw[m.nopv2LostCol || 'column_W']),
          ],
          [
            'bOPV',
            campaign.bopv_doses_per_vial,
            toInt(row.raw[m.bopvRecCol || 'column_Y']),
            toInt(row.raw[m.bopvUsedCol || 'column_Z']),
            toInt(row.raw[m.bopvPartCol || 'column_AA']),
            toInt(row.raw[m.bopvRetGoodCol || 'column_AB']),
            toInt(row.raw[m.bopvBrokenCol || 'column_AC']),
            toInt(row.raw[m.bopvBadVvmCol || 'column_AD']),
            toInt(row.raw[m.bopvLostCol || 'column_AE']),
          ],
        ] as const) {
          const closing = rec - used - part - retG - brk - bad - lost;
          const wastage = computeWastageRatePct(
            { vials_used: used, vials_partially_used: part, vials_broken: brk, vials_returned_bad_vvm: bad, vials_lost: lost },
            dPerVial,
            adminDoses,
            Boolean(campaign.include_lost_in_wastage)
          );
          await tx.execute(
            `INSERT INTO vaccine_inventory (
              daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
              vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
              vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
            ) VALUES ($1,$2,$3,0,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [reportId, vType, dPerVial, rec, used, part, retG, brk, bad, lost, closing, wastage, closing < 0 ? 1 : 0, now]
          );
        }

        await tx.execute(`DELETE FROM surveillance_alerts WHERE daily_report_id = $1`, [reportId]);
        for (const [aType, count] of [
          ['AFP', toInt(row.raw[m.afpCol || 'column_AG'])],
          ['AEFI', toInt(row.raw[m.aefiCol || 'column_AH'])],
        ] as const) {
          await tx.execute(
            `INSERT INTO surveillance_alerts (
              daily_report_id, campaign_id, campaign_day_id, woreda_id, alert_type, alert_count,
              reporting_date, status, created_by, import_batch_id, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,$10)`,
            [reportId, campaign.id, cDay.id, wId, aType, count, cDay.campaign_date, user.id, batchId, now]
          );
        }

        await tx.execute(`DELETE FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO zero_dose_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, identified_count, linked_count,
            vaccinated_count, recorded_by, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9)`,
          [reportId, campaign.id, cDay.id, wId, toInt(row.raw[m.zdIdCol || 'column_AL']), toInt(row.raw[m.zdVaccCol || 'column_AM']), user.id, batchId, now]
        );

        await tx.execute(`DELETE FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
        await tx.execute(
          `INSERT INTO under_vaccinated_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, identified_count, linked_count,
            vaccinated_count, recorded_by, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9)`,
          [reportId, campaign.id, cDay.id, wId, toInt(row.raw[m.uvIdCol || 'column_AN']), toInt(row.raw[m.uvVaccCol || 'column_AO']), user.id, batchId, now]
        );

        await tx.execute(`DELETE FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`, [
          campaign.id,
          cDay.id,
          wId,
        ]);
        const tPlan = toInt(row.raw[m.teamsPlannedCol || 'column_AP']);
        const tRep = toInt(row.raw[m.teamsReportedCol || 'column_AQ']);
        await tx.execute(
          `INSERT INTO vaccination_teams (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, teams_deployed,
            teams_expected_to_report, teams_reported, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8)`,
          [reportId, campaign.id, cDay.id, wId, tPlan, tRep, batchId, now]
        );

        await tx.execute(`DELETE FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`, [
          campaign.id,
          cDay.id,
          wId,
        ]);
        await tx.execute(
          `INSERT INTO social_mobilization_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, households_visited,
            caregivers_group_discussions, caregivers_home_ipc, import_batch_id, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            reportId,
            campaign.id,
            cDay.id,
            wId,
            toInt(row.raw[m.hhVisitedCol || 'column_AI']),
            toInt(row.raw[m.groupDiscCol || 'column_AJ']),
            toInt(row.raw[m.homeIpcCol || 'column_AK']),
            batchId,
            now,
          ]
        );

        importedCount++;
      }

      await tx.execute(
        `UPDATE import_batches SET status = $1, valid_rows = $2, completed_at = $3 WHERE id = $4`,
        [Number(batchRow?.error_rows || 0) > 0 ? 'PARTIAL' : 'IMPORTED', importedCount, now, batchId]
      );
    });

    stagedUploads.delete(batchId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'IMPORT_CONFIRMED',
      entityType: 'import_batches',
      entityId: batchId,
      afterState: { importedCount },
      req,
    });

    const campMeta = await db.queryOne<{ campaign_year: number; round_label: string | null; round_number: number }>(
      `SELECT campaign_year, round_label, round_number FROM campaigns WHERE id = $1`,
      [campaign.id]
    );
    void sendEmailNotification(db, {
      eventKey: 'NEW_CAMPAIGN_DATA_UPLOAD',
      variables: {
        campaign_year: campMeta ? String(campMeta.campaign_year) : '',
        campaign_round: campMeta ? (campMeta.round_label || `Round ${campMeta.round_number}`) : '',
        file_name: staged.fileName,
        imported_count: importedCount,
      },
      dedupKey: `upload_ok:${batchId}`,
      triggeredByUserId: user.id,
    }).catch(() => undefined);

    res.json({ ok: true, importedCount });
  }));

  // Step 10: Rollback Import Batch (deletes non-locked records created by batch)
  router.post('/:batchId/rollback', requirePermission('import_export:rollback'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const batchId = Number(req.params.batchId);
    const batch = await db.queryOne<{ id: number; status: string; import_type: string }>(
      `SELECT id, status, import_type FROM import_batches WHERE id = $1`,
      [batchId]
    );
    if (!batch) {
      res.status(404).json({ detail: 'Import batch not found.' });
      return;
    }
    if (batch.import_type === 'BASELINE_MASTER_SEED') {
      res.status(400).json({ detail: 'Baseline geographical master seed batch cannot be rolled back.' });
      return;
    }
    if (batch.status === 'ROLLED_BACK') {
      res.status(409).json({ detail: 'Import batch has already been rolled back.' });
      return;
    }

    const lockedCount = await db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM daily_reports WHERE import_batch_id = $1 AND is_locked = 1`,
      [batchId]
    );
    if (Number(lockedCount?.cnt || 0) > 0) {
      res.status(409).json({ detail: 'Cannot rollback batch because one or more imported reports have been approved and locked.' });
      return;
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(`DELETE FROM vaccination_teams WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM social_mobilization_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM surveillance_alerts WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM zero_dose_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM under_vaccinated_records WHERE import_batch_id = $1`, [batchId]);
      await tx.execute(`DELETE FROM daily_reports WHERE import_batch_id = $1 AND is_locked = 0`, [batchId]);
      await tx.execute(
        `UPDATE import_batches SET status = 'ROLLED_BACK', rolled_back_at = $1, rolled_back_by = $2 WHERE id = $3`,
        [now, user.id, batchId]
      );
    });

    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'IMPORT_ROLLED_BACK',
      entityType: 'import_batches',
      entityId: batchId,
      req,
    });
    res.json({ ok: true });
  }));

  // List 10 structured report definitions
  router.get('/export-catalog', requirePermission('import_export:export'), (_req: Request, res: Response) => {
    res.json({ reports: REPORT_CATALOG });
  });

  // Export any of the 10 OHB-PCMS reports in XLSX, CSV, or PDF
  router.get('/export', requirePermission('import_export:export'), asyncHandler(async (req: Request, res: Response, next) => {
    try {
      await handleStructuredExport(db, req, res);
    } catch (err) {
      next(err);
    }
  }));

  return router;
}
