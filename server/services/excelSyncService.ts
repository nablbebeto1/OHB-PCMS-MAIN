import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type { DbClient } from '../db/client.ts';
import { computeWastageRatePct } from '../routes/reports.ts';
import { createSnapshotFile } from '../routes/systemAdmin.ts';
import {
  normalizeGeoKey,
  resolveCanonicalWoredaName,
  resolveCanonicalZoneName,
} from '../utils/csv.ts';
import {
  autoMapColumns,
  DATASET_DEFINITIONS,
  detectBestDatasetType,
  parseUploadedSpreadsheet,
  safeKey,
  type ConflictMode,
  type DatasetType,
  type ParsedWorkbookResult,
  type TargetReportStatus,
} from './excelSyncDatasets.ts';

export const EXCEL_SYNC_UPLOAD_DIR = path.resolve(process.cwd(), process.env.UPLOAD_DIR || './uploads', 'excel_sync');

export function ensureSyncUploadDir(): string {
  fs.mkdirSync(EXCEL_SYNC_UPLOAD_DIR, { recursive: true });
  return EXCEL_SYNC_UPLOAD_DIR;
}

export function resolveSafeSyncFilePath(storedPath: string): string {
  const root = ensureSyncUploadDir();
  const resolved = path.resolve(root, path.basename(storedPath));
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('Unsafe file path rejected.');
  }
  return resolved;
}

export function sanitizeUploadFilename(originalName: string): string {
  const base = path.basename(originalName || 'upload.xlsx');
  return base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 140) || 'upload.xlsx';
}

export interface ValidationIssue {
  worksheet: string;
  rowNumber: number;
  column?: string;
  code: string;
  severity: 'ERROR' | 'WARNING';
  message: string;
  rawRow?: Record<string, string>;
}

export interface PreviewRowItem {
  worksheet: string;
  rowNumber: number;
  businessKey: string;
  zone: string;
  woreda: string;
  settlement: string;
  dayNumber: number | null;
  dayLabel: string;
  validationStatus: 'VALID' | 'INVALID' | 'DUPLICATE_IDENTICAL' | 'AMBIGUOUS_DUPLICATE';
  dbMatchStatus: 'NEW' | 'EXISTING' | 'LOCKED_CONFLICT' | 'N/A';
  plannedAction: 'INSERT' | 'UPDATE' | 'SKIP' | 'REVIEW_REQUIRED';
  issueMessages: string[];
  normalizedValues: Record<string, string | number | null>;
}

interface ResolvedGeoCache {
  regionNames: Set<string>;
  woredaByKey: Map<string, { id: number; name: string; zoneId: number; zoneName: string; regionId: number; regionName: string; administrativeUnitId?: number | null }>;
  woredaByNameOnly: Map<string, Array<{ id: number; name: string; zoneId: number; zoneName: string; regionId: number; regionName: string; administrativeUnitId?: number | null }>>;
  settlementByKey: Map<string, { id: number; name: string; woredaId: number }>;
  unitIdByWoredaId: Map<number, number>;
}

async function loadGeoCache(db: DbClient): Promise<ResolvedGeoCache> {
  const regions = await db.query<{ id: number; name: string }>(`SELECT id, name FROM regions WHERE is_active = 1`);
  const woredas = await db.query<{
    id: number;
    name: string;
    zone_id: number;
    zone_name: string;
    region_id: number;
    region_name: string;
  }>(
    `SELECT w.id, w.name, z.id AS zone_id, z.name AS zone_name, r.id AS region_id, r.name AS region_name
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     JOIN regions r ON r.id = z.region_id
     WHERE w.is_active = 1`
  );
  const settlements = await db.query<{ id: number; woreda_id: number; name: string }>(
    `SELECT id, woreda_id, name FROM settlements WHERE is_active = 1`
  );

  const regionNames = new Set(regions.map((r) => normalizeGeoKey(r.name)));
  type GeoItem = {
    id: number;
    name: string;
    zoneId: number;
    zoneName: string;
    regionId: number;
    regionName: string;
    administrativeUnitId?: number | null;
  };
  const woredaByKey = new Map<string, GeoItem>();
  const woredaByNameOnly = new Map<string, GeoItem[]>();
  const itemById = new Map<number, GeoItem>();

  for (const w of woredas) {
    const item: GeoItem = {
      id: Number(w.id),
      name: w.name,
      zoneId: Number(w.zone_id),
      zoneName: w.zone_name,
      regionId: Number(w.region_id),
      regionName: w.region_name,
      administrativeUnitId: null,
    };
    itemById.set(item.id, item);
    woredaByKey.set(`${normalizeGeoKey(w.zone_name)}::${normalizeGeoKey(w.name)}`, item);
    const wOnly = normalizeGeoKey(w.name);
    const list = woredaByNameOnly.get(wOnly) || [];
    list.push(item);
    woredaByNameOnly.set(wOnly, list);
  }

  // Overlay authoritative NEW_OROMIA structure aliases mapped strictly via confirmed exact matches
  const unitIdByWoredaId = new Map<number, number>();
  const newUnits = await db.query<{
    unit_id: number;
    zone_town_city: string;
    administration: string;
    administration_full_name: string;
    woreda_name: string;
    old_woreda_id: number;
  }>(
    `SELECT u.id AS unit_id, u.zone_town_city, u.administration, u.administration_full_name, u.woreda_name,
            m.old_woreda_id
     FROM administrative_structure_units u
     JOIN administrative_structures s ON s.id = u.structure_id
     JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
     WHERE s.code = 'NEW_OROMIA' AND u.is_active = 1
       AND m.mapping_status = 'CONFIRMED' AND m.old_woreda_id IS NOT NULL`
  ).catch(() => []);

  for (const nu of newUnits) {
    const wid = Number(nu.old_woreda_id);
    const base = itemById.get(wid);
    if (!base) continue;
    base.administrativeUnitId = Number(nu.unit_id);
    unitIdByWoredaId.set(wid, Number(nu.unit_id));
    const aliasItem: GeoItem = { ...base, zoneName: nu.zone_town_city, name: nu.woreda_name, administrativeUnitId: Number(nu.unit_id) };
    const nw = normalizeGeoKey(nu.woreda_name);
    for (const zVariant of [nu.zone_town_city, nu.administration, nu.administration_full_name]) {
      const nz = normalizeGeoKey(zVariant);
      if (nz && nw) {
        woredaByKey.set(`${nz}::${nw}`, aliasItem);
      }
    }
    const existingList = woredaByNameOnly.get(nw) || [];
    if (!existingList.some((x) => x.id === wid)) {
      existingList.push(aliasItem);
      woredaByNameOnly.set(nw, existingList);
    }
  }

  const settlementByKey = new Map<string, { id: number; name: string; woredaId: number }>();
  for (const s of settlements) {
    settlementByKey.set(`${Number(s.woreda_id)}::${normalizeGeoKey(s.name)}`, {
      id: Number(s.id),
      name: s.name,
      woredaId: Number(s.woreda_id),
    });
  }

  return { regionNames, woredaByKey, woredaByNameOnly, settlementByKey, unitIdByWoredaId };
}

function parseNonNegInt(raw: string | undefined): { valid: boolean; provided: boolean; value: number; error?: string } {
  const s = (raw ?? '').trim();
  if (s === '') return { valid: true, provided: false, value: 0 };
  if (s.startsWith('=')) {
    return { valid: false, provided: true, value: 0, error: `Unresolved formula "${s}"` };
  }
  if (/#REF!|#DIV\/0!|#VALUE!|#N\/A|#NAME\?/i.test(s)) {
    return { valid: false, provided: true, value: 0, error: `Spreadsheet error token "${s}"` };
  }
  const num = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(num)) {
    return { valid: false, provided: true, value: 0, error: `Non-numeric value "${s}"` };
  }
  if (num < 0) {
    return { valid: false, provided: true, value: 0, error: `Negative value (${s}) is not allowed` };
  }
  return { valid: true, provided: true, value: Math.round(num) };
}

function parseFlexibleDate(raw: string | undefined): { valid: boolean; provided: boolean; isoDate: string | null } {
  const s = (raw ?? '').trim();
  if (!s) return { valid: true, provided: false, isoDate: null };
  // ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) ? { valid: true, provided: true, isoDate: s } : { valid: false, provided: true, isoDate: null };
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yyyy = dmy[3];
    const iso = `${yyyy}-${mm}-${dd}`;
    const d = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && Number(mm) <= 12 && Number(dd) <= 31
      ? { valid: true, provided: true, isoDate: iso }
      : { valid: false, provided: true, isoDate: null };
  }
  // Excel numeric serial date
  if (/^\d{5}$/.test(s)) {
    const serial = Number(s);
    if (serial > 30000 && serial < 65000) {
      const utc = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return { valid: true, provided: true, isoDate: utc.toISOString().slice(0, 10) };
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return { valid: true, provided: true, isoDate: parsed.toISOString().slice(0, 10) };
  }
  return { valid: false, provided: true, isoDate: null };
}

function parseDayNumber(rawDay: string | undefined, sheetDayNumber: number | null): number | null {
  const s = (rawDay ?? '').trim();
  if (s) {
    const m = s.match(/(\d+)/);
    if (m) return Number(m[1]);
  }
  return sheetDayNumber;
}

function normalizeVaccineType(raw: string | undefined): string | null {
  const s = (raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return null;
  if (s === 'nopv2' || s === 'nopv') return 'nOPV2';
  if (s === 'bopv') return 'bOPV';
  if (s === 'ipv') return 'IPV';
  if (s === 'other') return 'OTHER';
  return null;
}

function normalizeAccessibilityStatus(raw: string | undefined): string | null {
  const s = (raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!s) return null;
  if (['ACCESSIBLE', 'PARTIALLY_ACCESSIBLE', 'INACCESSIBLE', 'ACCESS_RESTORED', 'UNDER_ASSESSMENT'].includes(s)) {
    return s;
  }
  if (s.includes('PARTIAL')) return 'PARTIALLY_ACCESSIBLE';
  if (s.includes('INACCESS')) return 'INACCESSIBLE';
  if (s.includes('RESTORED')) return 'ACCESS_RESTORED';
  if (s.includes('ACCESS')) return 'ACCESSIBLE';
  if (s.includes('ASSESS')) return 'UNDER_ASSESSMENT';
  return null;
}

export async function generateOfficialTemplateWorkbook(db: DbClient, datasetType: DatasetType): Promise<Buffer> {
  const def = DATASET_DEFINITIONS[datasetType];
  if (!def) throw new Error('Unsupported dataset type.');

  const newSample = await db.queryOne<{ zone_name: string; woreda_name: string }>(
    `SELECT u.zone_town_city AS zone_name, u.woreda_name
     FROM administrative_structure_units u
     JOIN administrative_structures s ON s.id = u.structure_id
     WHERE s.code = 'NEW_OROMIA' AND u.is_active = 1
     ORDER BY COALESCE(u.display_order, 99999), u.id LIMIT 1`
  ).catch(() => null);
  const sampleWoreda = newSample ?? await db.queryOne<{ zone_name: string; woreda_name: string }>(
    `SELECT z.name AS zone_name, w.name AS woreda_name
     FROM woredas w JOIN zones z ON z.id = w.zone_id
     WHERE w.is_active = 1
     ORDER BY w.id LIMIT 1`
  );

  const wb = new ExcelJS.Workbook();
  wb.creator = 'OHB-PCMS';
  wb.created = new Date();

  const sheetName = def.supportsMultiDaySheets ? 'Day1' : 'Campaign_Data';
  const ws = wb.addWorksheet(sheetName);
  const headers = def.fields.map((f) => f.label);
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF485EA9' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  headerRow.height = 28;

  const sampleRowValues = def.fields.map((f) => {
    if (f.key === 'zone' && sampleWoreda?.zone_name) return sampleWoreda.zone_name;
    if (f.key === 'woreda' && sampleWoreda?.woreda_name) return sampleWoreda.woreda_name;
    return f.sampleValue;
  });
  ws.addRow(sampleRowValues);

  def.fields.forEach((f, idx) => {
    const col = ws.getColumn(idx + 1);
    col.width = Math.max(18, Math.min(34, f.label.length + 6));
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  const dictSheet = wb.addWorksheet('Field_Guide');
  const dHdr = dictSheet.addRow(['Column Header', 'Required', 'Data Type', 'Description', 'Accepted Synonyms / Notes']);
  dHdr.eachCell((cell) => {
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3A99CF' } };
  });
  for (const f of def.fields) {
    dictSheet.addRow([
      f.label,
      f.required ? 'YES' : 'NO',
      f.type.toUpperCase(),
      f.description,
      f.aliases.join(', '),
    ]);
  }
  dictSheet.getColumn(1).width = 28;
  dictSheet.getColumn(2).width = 12;
  dictSheet.getColumn(3).width = 14;
  dictSheet.getColumn(4).width = 48;
  dictSheet.getColumn(5).width = 48;

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}

export async function createInitialSyncJob(
  db: DbClient,
  params: {
    campaignId: number;
    datasetType?: DatasetType;
    fileName: string;
    fileExt: 'xlsx' | 'xls' | 'csv';
    fileBuffer: Buffer;
    checksum: string;
    userId: number;
  }
): Promise<{
  jobId: number;
  campaign: { id: number; campaign_year: number; round_number: number; round_label: string | null; name: string };
  detectedDatasetType: DatasetType;
  parsed: ParsedWorkbookResult;
  suggestedMapping: Record<string, string>;
  matchedHeaders: Record<string, string>;
  unrecognizedColumns: Array<{ colKey: string; label: string; sampleValues: string[] }>;
  missingRequiredFields: string[];
}> {
  const campaign = await db.queryOne<{
    id: number;
    campaign_year: number;
    round_number: number;
    round_label: string | null;
    name: string;
  }>(`SELECT id, campaign_year, round_number, round_label, name FROM campaigns WHERE id = $1`, [params.campaignId]);
  if (!campaign) {
    throw new Error('Target campaign year/round not found.');
  }

  const parsed = await parseUploadedSpreadsheet(params.fileBuffer, params.fileExt);
  if (parsed.sheets.length === 0) {
    throw new Error('Uploaded file contains no readable worksheets.');
  }

  const uploadDir = ensureSyncUploadDir();
  const safeBase = sanitizeUploadFilename(params.fileName);
  const storedFileName = `${Date.now()}_${params.checksum.slice(0, 10)}_${safeBase}`;
  const storedPath = path.join(uploadDir, storedFileName);
  if (!storedPath.startsWith(uploadDir + path.sep)) {
    throw new Error('Unsafe upload storage path rejected.');
  }
  fs.writeFileSync(storedPath, params.fileBuffer);

  const primaryDataSheet = parsed.sheets.find((s) => !s.isSummarySheet) || parsed.sheets[0];
  const detectedDatasetType =
    params.datasetType && DATASET_DEFINITIONS[params.datasetType]
      ? params.datasetType
      : detectBestDatasetType(parsed.allColumns, primaryDataSheet.isOhbPositionalLayout);

  const auto = autoMapColumns(detectedDatasetType, parsed.allColumns, primaryDataSheet.isOhbPositionalLayout);
  const defaultSheets = parsed.sheets.filter((s) => !s.isSummarySheet).map((s) => s.worksheet);

  const jobId = await db.insertReturningId(
    `INSERT INTO excel_sync_jobs (
      campaign_id, campaign_year, round_number, structure_code, dataset_type,
      file_name, file_ext, file_size_bytes, file_checksum_sha256, stored_file_path,
      sync_status, selected_worksheets_json, mapping_json, total_rows, uploaded_by
    ) VALUES ($1,$2,$3,'NEW_OROMIA',$4,$5,$6,$7,$8,$9,'PENDING_VALIDATION',$10,$11,$12,$13)`,
    [
      campaign.id,
      campaign.campaign_year,
      campaign.round_number,
      detectedDatasetType,
      params.fileName,
      params.fileExt,
      params.fileBuffer.length,
      params.checksum,
      storedFileName,
      JSON.stringify(defaultSheets),
      JSON.stringify(auto.mapping),
      parsed.totalRows,
      params.userId,
    ]
  );

  return {
    jobId,
    campaign,
    detectedDatasetType,
    parsed,
    suggestedMapping: auto.mapping,
    matchedHeaders: auto.matchedHeaders,
    unrecognizedColumns: auto.unrecognizedColumns,
    missingRequiredFields: auto.missingRequiredFields,
  };
}

export async function validateSyncJob(
  db: DbClient,
  opts: {
    jobId: number;
    campaignId?: number;
    datasetType?: DatasetType;
    selectedWorksheets?: string[];
    mapping?: Record<string, string>;
    conflictMode?: ConflictMode;
    targetReportStatus?: TargetReportStatus;
  }
): Promise<{
  jobId: number;
  syncStatus: string;
  datasetType: DatasetType;
  campaign: { id: number; name: string; campaign_year: number; round_number: number; round_label: string | null };
  conflictMode: ConflictMode;
  targetReportStatus: TargetReportStatus;
  selectedWorksheets: string[];
  mapping: Record<string, string>;
  unrecognizedColumns: Array<{ colKey: string; label: string; sampleValues: string[] }>;
  missingRequiredFields: string[];
  counts: {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    duplicateRows: number;
    ambiguousRows: number;
    newRowsPlanned: number;
    updateRowsPlanned: number;
    skippedRowsPlanned: number;
    lockedConflictRows: number;
  };
  errors: ValidationIssue[];
  previewRows: PreviewRowItem[];
}> {
  const job = await db.queryOne<Record<string, unknown>>(`SELECT * FROM excel_sync_jobs WHERE id = $1`, [opts.jobId]);
  if (!job) throw new Error('Excel sync job not found.');

  const targetCampaignId = opts.campaignId || Number(job.campaign_id);
  const campaign = await db.queryOne<{
    id: number;
    name: string;
    campaign_year: number;
    round_number: number;
    round_label: string | null;
    total_days: number;
  }>(
    `SELECT id, name, campaign_year, round_number, round_label, total_days FROM campaigns WHERE id = $1`,
    [targetCampaignId]
  );
  if (!campaign) throw new Error('Target campaign not found.');

  const datasetType: DatasetType =
    opts.datasetType && DATASET_DEFINITIONS[opts.datasetType]
      ? opts.datasetType
      : (String(job.dataset_type) as DatasetType);
  const def = DATASET_DEFINITIONS[datasetType];

  const conflictMode: ConflictMode = ['INSERT_NEW', 'UPDATE_EXISTING', 'UPSERT'].includes(String(opts.conflictMode))
    ? (opts.conflictMode as ConflictMode)
    : (String(job.conflict_mode || 'UPSERT') as ConflictMode);

  const targetReportStatus: TargetReportStatus = ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(String(opts.targetReportStatus))
    ? (opts.targetReportStatus as TargetReportStatus)
    : (String(job.target_report_status || 'APPROVED') as TargetReportStatus);

  const fullPath = resolveSafeSyncFilePath(String(job.stored_file_path));
  if (!fs.existsSync(fullPath)) {
    throw new Error('Stored source Excel file is missing from server storage.');
  }
  const fileBuf = fs.readFileSync(fullPath);
  const parsed = await parseUploadedSpreadsheet(fileBuf, String(job.file_ext) as 'xlsx' | 'xls' | 'csv');

  const selectedWorksheets =
    Array.isArray(opts.selectedWorksheets) && opts.selectedWorksheets.length > 0
      ? opts.selectedWorksheets.map(String)
      : JSON.parse(String(job.selected_worksheets_json || '[]'));

  const wsSet = new Set<string>(
    selectedWorksheets.length > 0
      ? selectedWorksheets
      : parsed.sheets.filter((s) => !s.isSummarySheet).map((s) => s.worksheet)
  );

  const primarySheet = parsed.sheets.find((s) => wsSet.has(s.worksheet)) || parsed.sheets[0];
  const auto = autoMapColumns(datasetType, parsed.allColumns, primarySheet?.isOhbPositionalLayout || false);

  const incomingMapping: Record<string, string> = {};
  const rawMapping = opts.mapping && typeof opts.mapping === 'object' ? opts.mapping : JSON.parse(String(job.mapping_json || '{}'));
  for (const field of def.fields) {
    const k = safeKey(rawMapping[field.key] ?? auto.mapping[field.key] ?? '');
    if (k) incomingMapping[field.key] = k;
  }

  const mappedColKeys = new Set(Object.values(incomingMapping));
  const unrecognizedColumns = parsed.allColumns
    .filter((c) => !mappedColKeys.has(c.colKey))
    .map((c) => ({ colKey: c.colKey, label: c.label, sampleValues: c.sampleValues }));
  const missingRequiredFields = def.fields
    .filter((f) => f.required && !incomingMapping[f.key])
    .map((f) => f.label);

  const geoCache = await loadGeoCache(db);
  const days = await db.query<{ id: number; day_number: number; day_label: string; campaign_date: string }>(
    `SELECT id, day_number, day_label, campaign_date FROM campaign_days WHERE campaign_id = $1 ORDER BY day_number`,
    [campaign.id]
  );
  const dayByNumber = new Map(days.map((d) => [Number(d.day_number), d]));
  const dayByDate = new Map(days.map((d) => [String(d.campaign_date), d]));

  // Preload existing DB business keys for duplicate/update analysis
  const existingDailyMap = new Map<string, { id: number; is_locked: number }>();
  const existingDailyRows = await db.query<{
    id: number;
    campaign_day_id: number;
    woreda_id: number;
    settlement_id: number | null;
    is_locked: number;
  }>(`SELECT id, campaign_day_id, woreda_id, settlement_id, is_locked FROM daily_reports WHERE campaign_id = $1`, [campaign.id]);
  for (const dr of existingDailyRows) {
    existingDailyMap.set(`${dr.campaign_day_id}::${dr.woreda_id}::${dr.settlement_id ?? 'NULL'}`, {
      id: Number(dr.id),
      is_locked: Number(dr.is_locked),
    });
  }

  const existingTargetsSet = new Set<string>();
  const targetRows = await db.query<{ woreda_id: number; settlement_id: number | null }>(
    `SELECT woreda_id, settlement_id FROM campaign_targets WHERE campaign_id = $1`,
    [campaign.id]
  );
  for (const t of targetRows) {
    existingTargetsSet.add(`${t.woreda_id}::${t.settlement_id ?? 'NULL'}`);
  }

  const existingSecuritySet = new Set<string>();
  const secRows = await db.query<{ woreda_id: number; settlement_id: number }>(
    `SELECT woreda_id, settlement_id FROM security_affected_areas WHERE campaign_id = $1`,
    [campaign.id]
  );
  for (const s of secRows) {
    existingSecuritySet.add(`${s.woreda_id}::${s.settlement_id}`);
  }

  const existingVaccineSet = new Set<string>();
  const vacRows = await db.query<{ daily_report_id: number; vaccine_type: string }>(
    `SELECT vi.daily_report_id, vi.vaccine_type
     FROM vaccine_inventory vi
     JOIN daily_reports dr ON dr.id = vi.daily_report_id
     WHERE dr.campaign_id = $1`,
    [campaign.id]
  );
  for (const v of vacRows) {
    existingVaccineSet.add(`${v.daily_report_id}::${v.vaccine_type}`);
  }

  const errors: ValidationIssue[] = [];
  const failedRecords: Array<{ worksheet: string; rowNumber: number; errors: string[]; raw: Record<string, string> }> = [];
  const previewRows: PreviewRowItem[] = [];
  const seenBusinessKeys = new Map<string, string>(); // key -> normalized payload signature

  let totalDataRows = 0;
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;
  let ambiguousRows = 0;
  let newRowsPlanned = 0;
  let updateRowsPlanned = 0;
  let skippedRowsPlanned = 0;
  let lockedConflictRows = 0;

  for (const sheet of parsed.sheets) {
    if (!wsSet.has(sheet.worksheet)) continue;
    if (sheet.isSummarySheet) {
      errors.push({
        worksheet: sheet.worksheet,
        rowNumber: 1,
        code: 'SUMMARY_SHEET_EXCLUDED',
        severity: 'WARNING',
        message: `Worksheet "${sheet.worksheet}" appears to be a summary/pivot rollup sheet and was excluded from row import.`,
      });
      continue;
    }

    for (const row of sheet.rows) {
      if (row.rowNumber < sheet.dataStartRowNumber) continue;

      const rawZone = (row.cells[incomingMapping.zone || ''] || '').trim();
      const rawWoreda = (row.cells[incomingMapping.woreda || ''] || '').trim();
      const rawRegion = (row.cells[incomingMapping.region || ''] || '').trim();
      const rawSettlement = (row.cells[incomingMapping.settlement || ''] || '').trim();

      // Skip spreadsheet totals/rollup rows cleanly
      const firstText = `${rawRegion} ${rawZone} ${rawWoreda}`.toLowerCase();
      if (
        /\b(grand\s*total|sub\s*total|totals?|regional\s*total|zonal\s*total)\b/i.test(firstText) ||
        (!rawZone && !rawWoreda)
      ) {
        continue;
      }

      totalDataRows++;
      const rowIssues: string[] = [];

      // Region check if provided
      if (rawRegion && !geoCache.regionNames.has(normalizeGeoKey(rawRegion))) {
        rowIssues.push(`Unknown region "${rawRegion}"`);
      }

      // Zone + Woreda resolution
      const canonZone = resolveCanonicalZoneName(rawZone);
      const canonWoreda = resolveCanonicalWoredaName(rawWoreda);
      let geoMatch = geoCache.woredaByKey.get(`${normalizeGeoKey(canonZone)}::${normalizeGeoKey(canonWoreda)}`);
      if (!geoMatch && !rawZone && rawWoreda) {
        const candidates = geoCache.woredaByNameOnly.get(normalizeGeoKey(canonWoreda)) || [];
        if (candidates.length === 1) geoMatch = candidates[0];
      }

      if (!geoMatch) {
        rowIssues.push(`Unrecognized Zone/Woreda "${rawZone || '(blank)'} / ${rawWoreda || '(blank)'}"`);
      }

      // Settlement resolution if required or provided
      let settlementMatch: { id: number; name: string; woredaId: number } | undefined;
      if (rawSettlement && geoMatch) {
        settlementMatch = geoCache.settlementByKey.get(`${geoMatch.id}::${normalizeGeoKey(rawSettlement)}`);
        if (!settlementMatch && datasetType === 'SURVEILLANCE_SECURITY') {
          // Will require known settlement for security_affected_areas FK, or warn if not found
          rowIssues.push(`Settlement "${rawSettlement}" not found in Woreda "${geoMatch.name}"`);
        }
      }

      // Campaign Year & Round verification if mapped columns present
      if (incomingMapping.campaignYear) {
        const yrRaw = (row.cells[incomingMapping.campaignYear] || '').trim();
        if (yrRaw && Number(yrRaw) !== campaign.campaign_year) {
          rowIssues.push(`Year mismatch: row specifies ${yrRaw}, target campaign year is ${campaign.campaign_year}`);
        }
      }
      if (incomingMapping.campaignRound) {
        const rndRaw = (row.cells[incomingMapping.campaignRound] || '').trim();
        if (rndRaw) {
          const m = rndRaw.match(/(\d+)/);
          const rNum = m ? Number(m[1]) : NaN;
          if (!Number.isFinite(rNum) || rNum !== campaign.round_number) {
            rowIssues.push(`Round mismatch: row specifies "${rndRaw}", target round is Round ${campaign.round_number}`);
          }
        }
      }

      // Campaign Day & Date validation (for day-scoped datasets)
      const needsDay = datasetType !== 'REGIONAL_ZONAL_WOREDA_SUMMARY' && datasetType !== 'SURVEILLANCE_SECURITY';
      const parsedDate = parseFlexibleDate(row.cells[incomingMapping.reportingDate || '']);
      if (incomingMapping.reportingDate && !parsedDate.valid) {
        rowIssues.push(`Invalid reporting date "${row.cells[incomingMapping.reportingDate]}"`);
      }

      let matchedDay =
        parsedDate.isoDate && dayByDate.has(parsedDate.isoDate) ? dayByDate.get(parsedDate.isoDate) : undefined;
      const dayNumParsed = parseDayNumber(row.cells[incomingMapping.campaignDay || ''], sheet.detectedDayNumber);
      if (!matchedDay && dayNumParsed != null) {
        matchedDay = dayByNumber.get(dayNumParsed);
      }
      if (!matchedDay && needsDay) {
        if (dayNumParsed != null) {
          rowIssues.push(`Campaign Day ${dayNumParsed} does not exist in ${campaign.name} (total ${campaign.total_days} days)`);
        } else {
          rowIssues.push('Missing Campaign Day or valid Reporting Date');
        }
      }

      // Parse & validate all mapped numeric/date/enum fields
      const normalizedValues: Record<string, string | number | null> = {};
      for (const field of def.fields) {
        if (['region', 'zone', 'woreda', 'settlement', 'campaignYear', 'campaignRound', 'campaignDay', 'reportingDate'].includes(field.key)) {
          continue;
        }
        const colKey = incomingMapping[field.key];
        const rawVal = colKey ? (row.cells[colKey] ?? '').trim() : '';
        if (field.required && rawVal === '') {
          rowIssues.push(`Missing required value for "${field.label}"`);
          continue;
        }
        if (field.type === 'int') {
          const parsedInt = parseNonNegInt(rawVal);
          if (!parsedInt.valid) {
            rowIssues.push(`${field.label}: ${parsedInt.error}`);
          } else if (parsedInt.provided) {
            normalizedValues[field.key] = parsedInt.value;
          }
        } else if (field.type === 'date') {
          const dt = parseFlexibleDate(rawVal);
          if (!dt.valid) {
            rowIssues.push(`${field.label}: Invalid date "${rawVal}"`);
          } else if (dt.provided) {
            normalizedValues[field.key] = dt.isoDate;
          }
        } else if (field.type === 'enum') {
          if (field.key === 'vaccineType') {
            const vNorm = normalizeVaccineType(rawVal);
            if (rawVal && !vNorm) {
              rowIssues.push(`Invalid vaccine type "${rawVal}" (expected nOPV2, bOPV, IPV, or OTHER)`);
            } else if (vNorm) {
              normalizedValues[field.key] = vNorm;
            }
          } else if (field.key === 'accessibilityStatus') {
            const aNorm = normalizeAccessibilityStatus(rawVal);
            if (rawVal && !aNorm) {
              rowIssues.push(`Invalid accessibility status "${rawVal}"`);
            } else if (aNorm) {
              normalizedValues[field.key] = aNorm;
            }
          }
        } else if (rawVal !== '') {
          normalizedValues[field.key] = rawVal;
        }
      }

      // Dataset-specific consistency checks
      if (datasetType === 'TEAM_REPORTING') {
        const dep = Number(normalizedValues.teamsDeployed ?? 0);
        const rep = Number(normalizedValues.teamsReported ?? 0);
        if (dep > 0 && rep > dep) {
          rowIssues.push(`Teams Reported (${rep}) exceeds Teams Deployed (${dep})`);
        }
      }
      if (datasetType === 'VACCINE_UTILIZATION' && normalizedValues.vvmStage != null) {
        const stage = Number(normalizedValues.vvmStage);
        if (stage < 1 || stage > 4) {
          rowIssues.push(`VVM Stage must be between 1 and 4 (got ${stage})`);
        }
      }

      if (missingRequiredFields.length > 0 && totalDataRows === 1) {
        rowIssues.push(`Missing required mapped columns: ${missingRequiredFields.join(', ')}`);
      }

      // Determine business key for deduplication & DB conflict checks
      const wKey = geoMatch ? String(geoMatch.id) : `UNRESOLVED:${rawZone}:${rawWoreda}`;
      const sKey = settlementMatch ? String(settlementMatch.id) : 'NULL';
      const dKey = matchedDay ? String(matchedDay.id) : 'NODAY';
      let businessKey = `${campaign.id}::${dKey}::${wKey}::${sKey}`;
      if (datasetType === 'VACCINE_UTILIZATION') {
        businessKey = `${campaign.id}::${dKey}::${wKey}::${normalizedValues.vaccineType || 'UNKNOWN'}`;
      } else if (datasetType === 'REGIONAL_ZONAL_WOREDA_SUMMARY') {
        businessKey = `${campaign.id}::TARGET::${wKey}::${sKey}`;
      } else if (datasetType === 'SURVEILLANCE_SECURITY' && settlementMatch && !matchedDay) {
        businessKey = `${campaign.id}::SEC::${wKey}::${settlementMatch.id}`;
      }

      if (rowIssues.length > 0) {
        invalidRows++;
        for (const msg of rowIssues) {
          errors.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            code: 'ROW_VALIDATION_ERROR',
            severity: 'ERROR',
            message: msg,
          });
        }
        failedRecords.push({
          worksheet: sheet.worksheet,
          rowNumber: row.rowNumber,
          errors: rowIssues,
          raw: row.cells,
        });
        previewRows.push({
          worksheet: sheet.worksheet,
          rowNumber: row.rowNumber,
          businessKey,
          zone: geoMatch?.zoneName || rawZone,
          woreda: geoMatch?.name || rawWoreda,
          settlement: settlementMatch?.name || rawSettlement,
          dayNumber: matchedDay ? Number(matchedDay.day_number) : dayNumParsed,
          dayLabel: matchedDay ? matchedDay.day_label : dayNumParsed ? `Day ${dayNumParsed}` : '—',
          validationStatus: 'INVALID',
          dbMatchStatus: 'N/A',
          plannedAction: 'SKIP',
          issueMessages: rowIssues,
          normalizedValues,
        });
        continue;
      }

      // Check intra-file duplicates
      const payloadSig = JSON.stringify(normalizedValues);
      if (seenBusinessKeys.has(businessKey)) {
        const prevSig = seenBusinessKeys.get(businessKey)!;
        if (prevSig === payloadSig) {
          duplicateRows++;
          skippedRowsPlanned++;
          previewRows.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            businessKey,
            zone: geoMatch!.zoneName,
            woreda: geoMatch!.name,
            settlement: settlementMatch?.name || rawSettlement,
            dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
            dayLabel: matchedDay ? matchedDay.day_label : 'Target/Area',
            validationStatus: 'DUPLICATE_IDENTICAL',
            dbMatchStatus: 'EXISTING',
            plannedAction: 'SKIP',
            issueMessages: ['Identical duplicate row within uploaded file (will be skipped safely).'],
            normalizedValues,
          });
        } else {
          ambiguousRows++;
          errors.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            code: 'AMBIGUOUS_INTRA_FILE_DUPLICATE',
            severity: 'ERROR',
            message: `Conflicting duplicate record for ${geoMatch!.zoneName} / ${geoMatch!.name} (${matchedDay?.day_label || 'Summary'}) within the same upload.`,
          });
          failedRecords.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            errors: ['Conflicting duplicate key with differing values within file'],
            raw: row.cells,
          });
          previewRows.push({
            worksheet: sheet.worksheet,
            rowNumber: row.rowNumber,
            businessKey,
            zone: geoMatch!.zoneName,
            woreda: geoMatch!.name,
            settlement: settlementMatch?.name || rawSettlement,
            dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
            dayLabel: matchedDay ? matchedDay.day_label : 'Target/Area',
            validationStatus: 'AMBIGUOUS_DUPLICATE',
            dbMatchStatus: 'EXISTING',
            plannedAction: 'REVIEW_REQUIRED',
            issueMessages: ['Conflicting values on duplicate key inside uploaded file — requires review.'],
            normalizedValues,
          });
        }
        continue;
      }
      seenBusinessKeys.set(businessKey, payloadSig);

      // Check existing DB state
      let dbMatchStatus: 'NEW' | 'EXISTING' | 'LOCKED_CONFLICT' = 'NEW';
      if (datasetType === 'REGIONAL_ZONAL_WOREDA_SUMMARY') {
        if (existingTargetsSet.has(`${geoMatch!.id}::${settlementMatch ? settlementMatch.id : 'NULL'}`)) {
          dbMatchStatus = 'EXISTING';
        }
      } else if (datasetType === 'SURVEILLANCE_SECURITY' && settlementMatch && !matchedDay) {
        if (existingSecuritySet.has(`${geoMatch!.id}::${settlementMatch.id}`)) {
          dbMatchStatus = 'EXISTING';
        }
      } else if (matchedDay) {
        const dr = existingDailyMap.get(`${matchedDay.id}::${geoMatch!.id}::${settlementMatch ? settlementMatch.id : 'NULL'}`);
        if (dr) {
          if (dr.is_locked) {
            dbMatchStatus = 'LOCKED_CONFLICT';
          } else if (datasetType === 'VACCINE_UTILIZATION') {
            dbMatchStatus = existingVaccineSet.has(`${dr.id}::${normalizedValues.vaccineType}`) ? 'EXISTING' : 'NEW';
          } else {
            dbMatchStatus = 'EXISTING';
          }
        }
      }

      let plannedAction: 'INSERT' | 'UPDATE' | 'SKIP' | 'REVIEW_REQUIRED' = 'INSERT';
      if (dbMatchStatus === 'LOCKED_CONFLICT') {
        plannedAction = 'SKIP';
        lockedConflictRows++;
        skippedRowsPlanned++;
      } else if (dbMatchStatus === 'NEW') {
        if (conflictMode === 'UPDATE_EXISTING') {
          plannedAction = 'SKIP';
          skippedRowsPlanned++;
        } else {
          plannedAction = 'INSERT';
          newRowsPlanned++;
        }
      } else {
        if (conflictMode === 'INSERT_NEW') {
          plannedAction = 'SKIP';
          skippedRowsPlanned++;
        } else {
          plannedAction = 'UPDATE';
          updateRowsPlanned++;
        }
      }

      validRows++;
      previewRows.push({
        worksheet: sheet.worksheet,
        rowNumber: row.rowNumber,
        businessKey,
        zone: geoMatch!.zoneName,
        woreda: geoMatch!.name,
        settlement: settlementMatch?.name || rawSettlement,
        dayNumber: matchedDay ? Number(matchedDay.day_number) : null,
        dayLabel: matchedDay ? matchedDay.day_label : 'Target/Area',
        validationStatus: 'VALID',
        dbMatchStatus,
        plannedAction,
        issueMessages:
          dbMatchStatus === 'LOCKED_CONFLICT'
            ? ['Target daily report is approved/locked and will be preserved without overwrite.']
            : [],
        normalizedValues,
      });
    }
  }

  const syncStatus =
    validRows > 0 && invalidRows === 0 && ambiguousRows === 0 && missingRequiredFields.length === 0
      ? 'READY_TO_IMPORT'
      : 'VALIDATION_COMPLETED';

  const now = new Date().toISOString();
  const validationSummary = {
    conflictMode,
    targetReportStatus,
    unrecognizedColumns,
    missingRequiredFields,
    counts: {
      totalRows: totalDataRows,
      validRows,
      invalidRows,
      duplicateRows,
      ambiguousRows,
      newRowsPlanned,
      updateRowsPlanned,
      skippedRowsPlanned,
      lockedConflictRows,
    },
  };

  await db.execute(
    `UPDATE excel_sync_jobs SET
      campaign_id = $1,
      campaign_year = $2,
      round_number = $3,
      dataset_type = $4,
      sync_status = $5,
      conflict_mode = $6,
      target_report_status = $7,
      selected_worksheets_json = $8,
      mapping_json = $9,
      validation_summary_json = $10,
      validation_errors_json = $11,
      failed_records_json = $12,
      total_rows = $13,
      valid_rows = $14,
      invalid_rows = $15,
      duplicate_rows = $16,
      ambiguous_rows = $17,
      new_rows_planned = $18,
      update_rows_planned = $19,
      validated_at = $20
     WHERE id = $21`,
    [
      campaign.id,
      campaign.campaign_year,
      campaign.round_number,
      datasetType,
      syncStatus,
      conflictMode,
      targetReportStatus,
      JSON.stringify(Array.from(wsSet)),
      JSON.stringify(incomingMapping),
      JSON.stringify(validationSummary),
      JSON.stringify(errors.slice(0, 1000)),
      JSON.stringify(failedRecords.slice(0, 1000)),
      totalDataRows,
      validRows,
      invalidRows,
      duplicateRows,
      ambiguousRows,
      newRowsPlanned,
      updateRowsPlanned,
      now,
      opts.jobId,
    ]
  );

  return {
    jobId: opts.jobId,
    syncStatus,
    datasetType,
    campaign,
    conflictMode,
    targetReportStatus,
    selectedWorksheets: Array.from(wsSet),
    mapping: incomingMapping,
    unrecognizedColumns,
    missingRequiredFields,
    counts: validationSummary.counts,
    errors,
    previewRows,
  };
}

class SyncJournaler {
  private seq = 0;
  private tx: DbClient;
  private jobId: number;

  constructor(tx: DbClient, jobId: number) {
    this.tx = tx;
    this.jobId = jobId;
  }

  async insertAndJournal(targetTable: string, insertSql: string, params: unknown[]): Promise<number> {
    const id = await this.tx.insertReturningId(insertSql, params);
    const afterRow = await this.tx.queryOne<Record<string, unknown>>(`SELECT * FROM ${targetTable} WHERE id = $1`, [id]);
    this.seq += 1;
    await this.tx.execute(
      `INSERT INTO excel_sync_changes (sync_job_id, seq_order, target_table, record_id, operation, before_row_json, after_row_json)
       VALUES ($1, $2, $3, $4, 'INSERT', NULL, $5)`,
      [this.jobId, this.seq, targetTable, id, JSON.stringify(afterRow || { id })]
    );
    return id;
  }

  async updateAndJournal(
    targetTable: string,
    existingRow: Record<string, unknown>,
    updateSql: string,
    params: unknown[]
  ): Promise<void> {
    const id = Number(existingRow.id);
    await this.tx.execute(updateSql, params);
    const afterRow = await this.tx.queryOne<Record<string, unknown>>(`SELECT * FROM ${targetTable} WHERE id = $1`, [id]);
    this.seq += 1;
    await this.tx.execute(
      `INSERT INTO excel_sync_changes (sync_job_id, seq_order, target_table, record_id, operation, before_row_json, after_row_json)
       VALUES ($1, $2, $3, $4, 'UPDATE', $5, $6)`,
      [this.jobId, this.seq, targetTable, id, JSON.stringify(existingRow), JSON.stringify(afterRow || { id })]
    );
  }
}

function nonBlankVal(incoming: unknown, existing: unknown): unknown {
  if (incoming === undefined || incoming === null || incoming === '') return existing;
  return incoming;
}

export async function confirmExcelSyncJob(
  db: DbClient,
  opts: {
    jobId: number;
    actorId: number;
    actorUsername: string;
    allowPartialWithErrors?: boolean;
    conflictMode?: ConflictMode;
    targetReportStatus?: TargetReportStatus;
  }
): Promise<{
  jobId: number;
  syncStatus: string;
  insertedRows: number;
  updatedRows: number;
  skippedRows: number;
  failedRows: number;
  preImportBackupFile: string;
}> {
  const job = await db.queryOne<Record<string, unknown>>(`SELECT * FROM excel_sync_jobs WHERE id = $1`, [opts.jobId]);
  if (!job) throw new Error('Sync job not found.');
  if (['IMPORTING', 'SUCCESSFULLY_SYNCHRONIZED', 'PARTIALLY_SYNCHRONIZED'].includes(String(job.sync_status))) {
    throw new Error(`Sync job is already in status ${job.sync_status}.`);
  }

  const revalidated = await validateSyncJob(db, {
    jobId: opts.jobId,
    conflictMode: opts.conflictMode,
    targetReportStatus: opts.targetReportStatus,
  });

  if (
    (revalidated.counts.invalidRows > 0 || revalidated.counts.ambiguousRows > 0) &&
    !opts.allowPartialWithErrors
  ) {
    throw new Error(
      `Validation found ${revalidated.counts.invalidRows} invalid row(s) and ${revalidated.counts.ambiguousRows} ambiguous duplicate(s). Review errors and explicitly confirm excluding invalid rows to proceed.`
    );
  }

  const campaign = await db.queryOne<{
    id: number;
    nopv2_doses_per_vial: number;
    bopv_doses_per_vial: number;
    include_60_120m_in_total: number;
    include_lost_in_wastage: number;
  }>(`SELECT * FROM campaigns WHERE id = $1`, [revalidated.campaign.id]);
  if (!campaign) throw new Error('Target campaign missing.');

  const geoCache = await loadGeoCache(db);
  const days = await db.query<{ id: number; day_number: number; campaign_date: string }>(
    `SELECT id, day_number, campaign_date FROM campaign_days WHERE campaign_id = $1`,
    [campaign.id]
  );
  const dayByNumber = new Map(days.map((d) => [Number(d.day_number), d]));

  // Mandatory automatic pre-import backup checkpoint BEFORE any write
  const backup = await createSnapshotFile(
    db,
    opts.actorId,
    opts.actorUsername,
    'PRE_EXCEL_IMPORT',
    `Automatic pre-import safety checkpoint before Excel Sync Job #${opts.jobId} (${job.file_name})`
  );

  const now = new Date().toISOString();
  await db.execute(
    `UPDATE excel_sync_jobs SET
      sync_status = 'IMPORTING',
      pre_import_backup_id = $1,
      pre_import_backup_file = $2,
      confirmed_by = $3,
      confirmed_at = $4
     WHERE id = $5`,
    [backup.id, backup.fileName, opts.actorId, now, opts.jobId]
  );

  let insertedRows = 0;
  let updatedRows = 0;
  let skippedRows = 0;
  let failedRows = 0;

  try {
    await db.transaction(async (tx) => {
      const journal = new SyncJournaler(tx, opts.jobId);
      const conflictMode = revalidated.conflictMode;
      const targetStatus = revalidated.targetReportStatus;

      const ensureDailyReport = async (
        cDayId: number,
        woredaId: number,
        settlementId: number | null,
        remarks: string | null
      ): Promise<{ reportId: number; isLocked: boolean; created: boolean; updated: boolean }> => {
        const existing = await tx.queryOne<Record<string, unknown>>(
          settlementId == null
            ? `SELECT * FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL`
            : `SELECT * FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id = $4`,
          settlementId == null ? [campaign.id, cDayId, woredaId] : [campaign.id, cDayId, woredaId, settlementId]
        );

        if (existing) {
          if (Number(existing.is_locked) === 1) {
            return { reportId: Number(existing.id), isLocked: true, created: false, updated: false };
          }
          if (conflictMode === 'INSERT_NEW') {
            return { reportId: Number(existing.id), isLocked: false, created: false, updated: false };
          }
          const nextRemarks = nonBlankVal(remarks, existing.remarks) as string | null;
          const approvedBy = targetStatus === 'APPROVED' ? opts.actorId : existing.approved_by;
          const approvedAt = targetStatus === 'APPROVED' ? now : existing.approved_at;
          const nextSubmittedBy = targetStatus === 'APPROVED' ? null : (existing.submitted_by ?? null);
          await journal.updateAndJournal(
            'daily_reports',
            existing,
            `UPDATE daily_reports SET status = $1, remarks = $2, approved_by = $3, approved_at = $4, submitted_by = $5, version_number = version_number + 1, updated_at = $6 WHERE id = $7`,
            [targetStatus, nextRemarks, approvedBy ?? null, approvedAt ?? null, nextSubmittedBy, now, Number(existing.id)]
          );
          return { reportId: Number(existing.id), isLocked: false, created: false, updated: true };
        }

        if (conflictMode === 'UPDATE_EXISTING') {
          return { reportId: 0, isLocked: false, created: false, updated: false };
        }

        const reportScope = settlementId != null ? 'SETTLEMENT_SECURITY' : 'WOREDA';
        const submittedBy = targetStatus === 'SUBMITTED' ? opts.actorId : null;
        const submittedAt = targetStatus === 'SUBMITTED' ? now : null;
        const approvedBy = targetStatus === 'APPROVED' ? opts.actorId : null;
        const approvedAt = targetStatus === 'APPROVED' ? now : null;

        const adminUnitId = geoCache.unitIdByWoredaId.get(woredaId) ?? null;
        const reportId = await journal.insertAndJournal(
          'daily_reports',
          `INSERT INTO daily_reports (
            campaign_id, campaign_day_id, structure_code, administrative_unit_id, woreda_id, settlement_id, report_scope, status,
            remarks, created_by, submitted_by, submitted_at, approved_by, approved_at, updated_at
          ) VALUES ($1,$2,'NEW_OROMIA',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            campaign.id,
            cDayId,
            adminUnitId,
            woredaId,
            settlementId,
            reportScope,
            targetStatus,
            remarks,
            opts.actorId,
            submittedBy,
            submittedAt,
            approvedBy,
            approvedAt,
            now,
          ]
        );
        return { reportId, isLocked: false, created: true, updated: false };
      };

      const upsertTarget = async (
        woredaId: number,
        settlementId: number | null,
        vals: Record<string, string | number | null>
      ): Promise<'INSERTED' | 'UPDATED' | 'SKIPPED'> => {
        const planned = vals.plannedTarget != null ? Number(vals.plannedTarget) : null;
        if (planned == null && vals.target0_11m == null && vals.target12_59m == null && vals.target60_120m == null) {
          return 'SKIPPED';
        }
        const existing = await tx.queryOne<Record<string, unknown>>(
          settlementId == null
            ? `SELECT * FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id IS NULL`
            : `SELECT * FROM campaign_targets WHERE campaign_id = $1 AND woreda_id = $2 AND settlement_id = $3`,
          settlementId == null ? [campaign.id, woredaId] : [campaign.id, woredaId, settlementId]
        );
        if (existing) {
          if (conflictMode === 'INSERT_NEW') return 'SKIPPED';
          await journal.updateAndJournal(
            'campaign_targets',
            existing,
            `UPDATE campaign_targets SET
              total_planned_target = $1,
              target_0_11m = $2,
              target_12_59m = $3,
              target_60_120m = $4,
              daily_target_override = $5,
              updated_at = $6
             WHERE id = $7`,
            [
              nonBlankVal(planned, existing.total_planned_target),
              nonBlankVal(vals.target0_11m, existing.target_0_11m),
              nonBlankVal(vals.target12_59m, existing.target_12_59m),
              nonBlankVal(vals.target60_120m, existing.target_60_120m),
              nonBlankVal(vals.dailyTargetOverride, existing.daily_target_override),
              now,
              Number(existing.id),
            ]
          );
          return 'UPDATED';
        }
        if (conflictMode === 'UPDATE_EXISTING') return 'SKIPPED';
        const adminUnitId = geoCache.unitIdByWoredaId.get(woredaId) ?? null;
        await journal.insertAndJournal(
          'campaign_targets',
          `INSERT INTO campaign_targets (
            campaign_id, structure_code, administrative_unit_id, woreda_id, settlement_id, total_planned_target,
            target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
          ) VALUES ($1,'NEW_OROMIA',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            campaign.id,
            adminUnitId,
            woredaId,
            settlementId,
            planned ?? 0,
            vals.target0_11m ?? null,
            vals.target12_59m ?? null,
            vals.target60_120m ?? null,
            vals.dailyTargetOverride ?? null,
            opts.actorId,
            now,
          ]
        );
        return 'INSERTED';
      };

      for (const row of revalidated.previewRows) {
        if (row.validationStatus !== 'VALID') {
          if (row.validationStatus === 'DUPLICATE_IDENTICAL') skippedRows++;
          else failedRows++;
          continue;
        }
        if (row.plannedAction === 'SKIP') {
          skippedRows++;
          continue;
        }

        const geo = geoCache.woredaByKey.get(`${normalizeGeoKey(row.zone)}::${normalizeGeoKey(row.woreda)}`);
        if (!geo) {
          failedRows++;
          continue;
        }
        const settlementMatch = row.settlement
          ? geoCache.settlementByKey.get(`${geo.id}::${normalizeGeoKey(row.settlement)}`)
          : undefined;
        const settlementId = settlementMatch ? settlementMatch.id : null;
        const v = row.normalizedValues;
        const ds = revalidated.datasetType;

        if (ds === 'REGIONAL_ZONAL_WOREDA_SUMMARY') {
          const outcome = await upsertTarget(geo.id, settlementId, v);
          if (outcome === 'INSERTED') insertedRows++;
          else if (outcome === 'UPDATED') updatedRows++;
          else skippedRows++;
          continue;
        }

        if (ds === 'SURVEILLANCE_SECURITY' && settlementId && (v.accessibilityStatus != null || v.unreachedPopulation != null)) {
          const existingSec = await tx.queryOne<Record<string, unknown>>(
            `SELECT * FROM security_affected_areas WHERE campaign_id = $1 AND settlement_id = $2`,
            [campaign.id, settlementId]
          );
          if (existingSec) {
            if (conflictMode !== 'INSERT_NEW') {
              await journal.updateAndJournal(
                'security_affected_areas',
                existingSec,
                `UPDATE security_affected_areas SET
                  accessibility_status = $1,
                  unreached_population = $2,
                  security_classification = $3,
                  responsible_officer_name = $4,
                  operational_remarks = $5,
                  last_status_update = $6,
                  updated_at = $6
                 WHERE id = $7`,
                [
                  nonBlankVal(v.accessibilityStatus, existingSec.accessibility_status),
                  nonBlankVal(v.unreachedPopulation, existingSec.unreached_population),
                  nonBlankVal(v.securityClassification, existingSec.security_classification),
                  nonBlankVal(v.responsibleOfficer, existingSec.responsible_officer_name),
                  nonBlankVal(v.followUpNotes, existingSec.operational_remarks),
                  now,
                  Number(existingSec.id),
                ]
              );
              updatedRows++;
            } else {
              skippedRows++;
            }
          } else if (conflictMode !== 'UPDATE_EXISTING') {
            await journal.insertAndJournal(
              'security_affected_areas',
              `INSERT INTO security_affected_areas (
                campaign_id, woreda_id, settlement_id, security_classification, accessibility_status,
                unreached_population, responsible_officer_name, operational_remarks, last_status_update, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
              [
                campaign.id,
                geo.id,
                settlementId,
                v.securityClassification || 'CONFLICT_AFFECTED',
                v.accessibilityStatus || 'UNDER_ASSESSMENT',
                Number(v.unreachedPopulation ?? 0),
                v.responsibleOfficer ?? null,
                v.followUpNotes ?? null,
                now,
              ]
            );
            insertedRows++;
          } else {
            skippedRows++;
          }
          if (!row.dayNumber) continue;
        }

        const cDay = row.dayNumber ? dayByNumber.get(row.dayNumber) : undefined;
        if (!cDay) {
          skippedRows++;
          continue;
        }

        if ((ds === 'COMBINED_DAILY_WORKBOOK' || ds === 'VACCINATION_COVERAGE') && v.plannedTarget != null && Number(v.plannedTarget) > 0) {
          await upsertTarget(geo.id, settlementId, v);
        }

        const drOutcome = await ensureDailyReport(
          cDay.id,
          geo.id,
          settlementId,
          (v.remarks as string) || (v.followUpNotes as string) || null
        );
        if (drOutcome.isLocked || drOutcome.reportId === 0) {
          skippedRows++;
          continue;
        }
        const reportId = drOutcome.reportId;
        let rowOperation: 'INSERT' | 'UPDATE' = drOutcome.created ? 'INSERT' : 'UPDATE';

        // Vaccination records
        if (ds === 'COMBINED_DAILY_WORKBOOK' || ds === 'VACCINATION_COVERAGE') {
          const exVac = await tx.queryOne<Record<string, unknown>>(
            `SELECT * FROM vaccination_records WHERE daily_report_id = $1`,
            [reportId]
          );
          const a0v = Number(nonBlankVal(v.age0_11VaccBefore, exVac?.age_0_11m_vaccinated_before ?? 0));
          const a0u = Number(nonBlankVal(v.age0_11NotVaccBefore, exVac?.age_0_11m_not_vaccinated_before ?? 0));
          const a12v = Number(nonBlankVal(v.age12_59VaccBefore, exVac?.age_12_59m_vaccinated_before ?? 0));
          const a12u = Number(nonBlankVal(v.age12_59NotVaccBefore, exVac?.age_12_59m_not_vaccinated_before ?? 0));
          const a60v = Number(nonBlankVal(v.age60_120VaccBefore, exVac?.age_60_120m_vaccinated_before ?? 0));
          const a60u = Number(nonBlankVal(v.age60_120NotVaccBefore, exVac?.age_60_120m_not_vaccinated_before ?? 0));

          if (exVac) {
            await journal.updateAndJournal(
              'vaccination_records',
              exVac,
              `UPDATE vaccination_records SET
                age_0_11m_vaccinated_before = $1, age_0_11m_not_vaccinated_before = $2,
                age_12_59m_vaccinated_before = $3, age_12_59m_not_vaccinated_before = $4,
                age_60_120m_vaccinated_before = $5, age_60_120m_not_vaccinated_before = $6,
                updated_at = $7
               WHERE id = $8`,
              [a0v, a0u, a12v, a12u, a60v, a60u, now, Number(exVac.id)]
            );
          } else {
            await journal.insertAndJournal(
              'vaccination_records',
              `INSERT INTO vaccination_records (
                daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
                age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
                age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [reportId, a0v, a0u, a12v, a12u, a60v, a60u, now]
            );
          }
        }

        // Combined Daily Workbook -> Vaccine Inventory (nOPV2 & bOPV), Alerts, SocMob, ZD, UV, Teams
        if (ds === 'COMBINED_DAILY_WORKBOOK') {
          const vacRec = await tx.queryOne<Record<string, unknown>>(`SELECT * FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
          const adminDoses = vacRec
            ? Number(vacRec.age_0_11m_vaccinated_before) +
              Number(vacRec.age_0_11m_not_vaccinated_before) +
              Number(vacRec.age_12_59m_vaccinated_before) +
              Number(vacRec.age_12_59m_not_vaccinated_before) +
              (campaign.include_60_120m_in_total
                ? Number(vacRec.age_60_120m_vaccinated_before) + Number(vacRec.age_60_120m_not_vaccinated_before)
                : 0)
            : 0;

          for (const spec of [
            {
              vType: 'nOPV2',
              dPerVial: campaign.nopv2_doses_per_vial,
              rec: v.nopv2Rec,
              used: v.nopv2Used,
              part: v.nopv2Part,
              retG: v.nopv2RetGood,
              brk: v.nopv2Broken,
              bad: v.nopv2BadVvm,
              lost: v.nopv2Lost,
            },
            {
              vType: 'bOPV',
              dPerVial: campaign.bopv_doses_per_vial,
              rec: v.bopvRec,
              used: v.bopvUsed,
              part: v.bopvPart,
              retG: v.bopvRetGood,
              brk: v.bopvBroken,
              bad: v.bopvBadVvm,
              lost: v.bopvLost,
            },
          ]) {
            const exInv = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
              [reportId, spec.vType]
            );
            const rRec = Number(nonBlankVal(spec.rec, exInv?.vials_received ?? 0));
            const rUsed = Number(nonBlankVal(spec.used, exInv?.vials_used ?? 0));
            const rPart = Number(nonBlankVal(spec.part, exInv?.vials_partially_used ?? 0));
            const rRetG = Number(nonBlankVal(spec.retG, exInv?.vials_returned_unused_good ?? 0));
            const rBrk = Number(nonBlankVal(spec.brk, exInv?.vials_broken ?? 0));
            const rBad = Number(nonBlankVal(spec.bad, exInv?.vials_returned_bad_vvm ?? 0));
            const rLost = Number(nonBlankVal(spec.lost, exInv?.vials_lost ?? 0));
            const closing = Number(exInv?.vials_opening ?? 0) + rRec - rUsed - rPart - rRetG - rBrk - rBad - rLost;
            const wastage = computeWastageRatePct(
              { vials_used: rUsed, vials_partially_used: rPart, vials_broken: rBrk, vials_returned_bad_vvm: rBad, vials_lost: rLost },
              spec.dPerVial,
              adminDoses,
              Boolean(campaign.include_lost_in_wastage)
            );
            if (exInv) {
              await journal.updateAndJournal(
                'vaccine_inventory',
                exInv,
                `UPDATE vaccine_inventory SET
                  vials_received = $1, vials_used = $2, vials_partially_used = $3, vials_returned_unused_good = $4,
                  vials_broken = $5, vials_returned_bad_vvm = $6, vials_lost = $7, vials_closing = $8,
                  computed_wastage_rate_pct = $9, discrepancy_flag = $10, updated_at = $11
                 WHERE id = $12`,
                [rRec, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now, Number(exInv.id)]
              );
            } else {
              await journal.insertAndJournal(
                'vaccine_inventory',
                `INSERT INTO vaccine_inventory (
                  daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
                  vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
                  vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
                ) VALUES ($1,$2,$3,0,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [reportId, spec.vType, spec.dPerVial, rRec, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now]
              );
            }
          }

          // Surveillance (AFP & AEFI)
          for (const [aType, countVal] of [
            ['AFP', v.afpCount],
            ['AEFI', v.aefiCount],
          ] as const) {
            if (countVal == null) continue;
            const exAlert = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
              [reportId, aType]
            );
            if (exAlert) {
              await journal.updateAndJournal(
                'surveillance_alerts',
                exAlert,
                `UPDATE surveillance_alerts SET alert_count = $1, updated_at = $2 WHERE id = $3`,
                [Number(countVal), now, Number(exAlert.id)]
              );
            } else {
              await journal.insertAndJournal(
                'surveillance_alerts',
                `INSERT INTO surveillance_alerts (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type,
                  alert_count, reporting_date, status, created_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, aType, Number(countVal), cDay.campaign_date, opts.actorId, now]
              );
            }
          }

          // Zero-dose & Under-vaccinated
          if (v.zdIdentified != null || v.zdVaccinated != null) {
            const exZd = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM zero_dose_records WHERE daily_report_id = $1`,
              [reportId]
            );
            const idCnt = Number(nonBlankVal(v.zdIdentified, exZd?.identified_count ?? 0));
            const vacCnt = Number(nonBlankVal(v.zdVaccinated, exZd?.vaccinated_count ?? 0));
            if (exZd) {
              await journal.updateAndJournal(
                'zero_dose_records',
                exZd,
                `UPDATE zero_dose_records SET identified_count = $1, linked_count = $1, vaccinated_count = $2, updated_at = $3 WHERE id = $4`,
                [idCnt, vacCnt, now, Number(exZd.id)]
              );
            } else {
              await journal.insertAndJournal(
                'zero_dose_records',
                `INSERT INTO zero_dose_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, vacCnt, opts.actorId, now]
              );
            }
          }

          if (v.uvIdentified != null || v.uvVaccinated != null) {
            const exUv = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`,
              [reportId]
            );
            const idCnt = Number(nonBlankVal(v.uvIdentified, exUv?.identified_count ?? 0));
            const vacCnt = Number(nonBlankVal(v.uvVaccinated, exUv?.vaccinated_count ?? 0));
            if (exUv) {
              await journal.updateAndJournal(
                'under_vaccinated_records',
                exUv,
                `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $1, vaccinated_count = $2, updated_at = $3 WHERE id = $4`,
                [idCnt, vacCnt, now, Number(exUv.id)]
              );
            } else {
              await journal.insertAndJournal(
                'under_vaccinated_records',
                `INSERT INTO under_vaccinated_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, vacCnt, opts.actorId, now]
              );
            }
          }

          // Vaccination Teams
          if (v.teamsPlanned != null || v.teamsReported != null) {
            const exTeam = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
              [campaign.id, cDay.id, geo.id]
            );
            const dep = Number(nonBlankVal(v.teamsPlanned, exTeam?.teams_deployed ?? 0));
            const rep = Number(nonBlankVal(v.teamsReported, exTeam?.teams_reported ?? 0));
            if (exTeam) {
              await journal.updateAndJournal(
                'vaccination_teams',
                exTeam,
                `UPDATE vaccination_teams SET teams_deployed = $1, teams_expected_to_report = $1, teams_reported = $2, updated_at = $3 WHERE id = $4`,
                [dep, rep, now, Number(exTeam.id)]
              );
            } else {
              await journal.insertAndJournal(
                'vaccination_teams',
                `INSERT INTO vaccination_teams (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id,
                  teams_deployed, teams_expected_to_report, teams_reported, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$5,$6,$7)`,
                [reportId, campaign.id, cDay.id, geo.id, dep, rep, now]
              );
            }
          }

          // Social Mobilization
          if (v.hhVisited != null || v.groupDisc != null || v.homeIpc != null) {
            const exSm = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
              [campaign.id, cDay.id, geo.id]
            );
            const hh = Number(nonBlankVal(v.hhVisited, exSm?.households_visited ?? 0));
            const gd = Number(nonBlankVal(v.groupDisc, exSm?.caregivers_group_discussions ?? 0));
            const ipc = Number(nonBlankVal(v.homeIpc, exSm?.caregivers_home_ipc ?? 0));
            if (exSm) {
              await journal.updateAndJournal(
                'social_mobilization_records',
                exSm,
                `UPDATE social_mobilization_records SET households_visited = $1, caregivers_group_discussions = $2, caregivers_home_ipc = $3, updated_at = $4 WHERE id = $5`,
                [hh, gd, ipc, now, Number(exSm.id)]
              );
            } else {
              await journal.insertAndJournal(
                'social_mobilization_records',
                `INSERT INTO social_mobilization_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id,
                  households_visited, caregivers_group_discussions, caregivers_home_ipc, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [reportId, campaign.id, cDay.id, geo.id, hh, gd, ipc, now]
              );
            }
          }
        } else if (ds === 'TEAM_REPORTING') {
          const exTeam = await tx.queryOne<Record<string, unknown>>(
            `SELECT * FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
            [campaign.id, cDay.id, geo.id]
          );
          const dep = Number(nonBlankVal(v.teamsDeployed, exTeam?.teams_deployed ?? 0));
          const exp = Number(nonBlankVal(v.teamsExpected, exTeam?.teams_expected_to_report ?? dep));
          const rep = Number(nonBlankVal(v.teamsReported, exTeam?.teams_reported ?? 0));
          const gNote = nonBlankVal(v.geoNote, exTeam?.geographical_assignment_note) as string | null;
          const pNote = nonBlankVal(v.performanceNotes, exTeam?.performance_notes) as string | null;
          if (exTeam) {
            await journal.updateAndJournal(
              'vaccination_teams',
              exTeam,
              `UPDATE vaccination_teams SET teams_deployed = $1, teams_expected_to_report = $2, teams_reported = $3, geographical_assignment_note = $4, performance_notes = $5, updated_at = $6 WHERE id = $7`,
              [dep, exp, rep, gNote, pNote, now, Number(exTeam.id)]
            );
            rowOperation = 'UPDATE';
          } else {
            await journal.insertAndJournal(
              'vaccination_teams',
              `INSERT INTO vaccination_teams (
                daily_report_id, campaign_id, campaign_day_id, woreda_id,
                teams_deployed, teams_expected_to_report, teams_reported, geographical_assignment_note, performance_notes, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [reportId, campaign.id, cDay.id, geo.id, dep, exp, rep, gNote, pNote, now]
            );
          }
        } else if (ds === 'VACCINE_UTILIZATION') {
          const vType = String(v.vaccineType || 'nOPV2');
          const dPerVial = vType === 'nOPV2' ? campaign.nopv2_doses_per_vial : campaign.bopv_doses_per_vial;
          const exInv = await tx.queryOne<Record<string, unknown>>(
            `SELECT * FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
            [reportId, vType]
          );
          const rOpen = Number(nonBlankVal(v.vialsOpening, exInv?.vials_opening ?? 0));
          const rRec = Number(nonBlankVal(v.vialsReceived, exInv?.vials_received ?? 0));
          const rDist = Number(nonBlankVal(v.vialsDistributed, exInv?.vials_distributed ?? 0));
          const rUsed = Number(nonBlankVal(v.vialsUsed, exInv?.vials_used ?? 0));
          const rPart = Number(nonBlankVal(v.vialsPartiallyUsed, exInv?.vials_partially_used ?? 0));
          const rRetG = Number(nonBlankVal(v.vialsReturnedGood, exInv?.vials_returned_unused_good ?? 0));
          const rBrk = Number(nonBlankVal(v.vialsBroken, exInv?.vials_broken ?? 0));
          const rBad = Number(nonBlankVal(v.vialsBadVvm, exInv?.vials_returned_bad_vvm ?? 0));
          const rLost = Number(nonBlankVal(v.vialsLost, exInv?.vials_lost ?? 0));
          const closing = rOpen + rRec - rDist - rUsed - rPart - rRetG - rBrk - rBad - rLost;
          const wastage = computeWastageRatePct(
            { vials_used: rUsed, vials_partially_used: rPart, vials_broken: rBrk, vials_returned_bad_vvm: rBad, vials_lost: rLost },
            dPerVial,
            0,
            Boolean(campaign.include_lost_in_wastage)
          );
          if (exInv) {
            await journal.updateAndJournal(
              'vaccine_inventory',
              exInv,
              `UPDATE vaccine_inventory SET
                vials_opening = $1, vials_received = $2, vials_distributed = $3, vials_used = $4,
                vials_partially_used = $5, vials_returned_unused_good = $6, vials_broken = $7,
                vials_returned_bad_vvm = $8, vials_lost = $9, vials_closing = $10,
                computed_wastage_rate_pct = $11, discrepancy_flag = $12, updated_at = $13
               WHERE id = $14`,
              [rOpen, rRec, rDist, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now, Number(exInv.id)]
            );
            rowOperation = 'UPDATE';
          } else {
            await journal.insertAndJournal(
              'vaccine_inventory',
              `INSERT INTO vaccine_inventory (
                daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
                vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
                vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, updated_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [reportId, vType, dPerVial, rOpen, rRec, rDist, rUsed, rPart, rRetG, rBrk, rBad, rLost, closing, wastage, closing < 0 ? 1 : 0, now]
            );
          }
          if (rUsed > 0 || rRec > 0) {
            await journal.insertAndJournal(
              'vaccine_transactions',
              `INSERT INTO vaccine_transactions (
                campaign_id, campaign_day_id, woreda_id, vaccine_type, txn_type, vials_delta,
                batch_number, expiry_date, vvm_stage, reference_note, recorded_by
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [
                campaign.id,
                cDay.id,
                geo.id,
                vType,
                rRec > 0 ? 'RECEIVED' : 'USED',
                rRec > 0 ? rRec : -rUsed,
                v.batchNumber ?? null,
                v.expiryDate ?? null,
                v.vvmStage != null ? Number(v.vvmStage) : null,
                (v.referenceNote as string) || `Excel Sync Job #${opts.jobId}`,
                opts.actorId,
              ]
            );
          }
        } else if (ds === 'ZERO_DOSE_MISSED') {
          if (v.zdIdentified != null || v.zdVaccinated != null || v.zdLinked != null) {
            const exZd = await tx.queryOne<Record<string, unknown>>(`SELECT * FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
            const idCnt = Number(nonBlankVal(v.zdIdentified, exZd?.identified_count ?? 0));
            const lnkCnt = Number(nonBlankVal(v.zdLinked, exZd?.linked_count ?? idCnt));
            const vacCnt = Number(nonBlankVal(v.zdVaccinated, exZd?.vaccinated_count ?? 0));
            if (exZd) {
              await journal.updateAndJournal(
                'zero_dose_records',
                exZd,
                `UPDATE zero_dose_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, unique_child_code = $4, follow_up_notes = $5, updated_at = $6 WHERE id = $7`,
                [idCnt, lnkCnt, vacCnt, nonBlankVal(v.uniqueChildCode, exZd.unique_child_code), nonBlankVal(v.followUpNotes, exZd.follow_up_notes), now, Number(exZd.id)]
              );
              rowOperation = 'UPDATE';
            } else {
              await journal.insertAndJournal(
                'zero_dose_records',
                `INSERT INTO zero_dose_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, unique_child_code, follow_up_notes, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, lnkCnt, vacCnt, v.uniqueChildCode ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
          if (v.uvIdentified != null || v.uvVaccinated != null || v.uvLinked != null) {
            const exUv = await tx.queryOne<Record<string, unknown>>(`SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
            const idCnt = Number(nonBlankVal(v.uvIdentified, exUv?.identified_count ?? 0));
            const lnkCnt = Number(nonBlankVal(v.uvLinked, exUv?.linked_count ?? idCnt));
            const vacCnt = Number(nonBlankVal(v.uvVaccinated, exUv?.vaccinated_count ?? 0));
            if (exUv) {
              await journal.updateAndJournal(
                'under_vaccinated_records',
                exUv,
                `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, unique_child_code = $4, follow_up_notes = $5, updated_at = $6 WHERE id = $7`,
                [idCnt, lnkCnt, vacCnt, nonBlankVal(v.uniqueChildCode, exUv.unique_child_code), nonBlankVal(v.followUpNotes, exUv.follow_up_notes), now, Number(exUv.id)]
              );
              rowOperation = 'UPDATE';
            } else {
              await journal.insertAndJournal(
                'under_vaccinated_records',
                `INSERT INTO under_vaccinated_records (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
                  identified_count, linked_count, vaccinated_count, unique_child_code, follow_up_notes, recorded_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, idCnt, lnkCnt, vacCnt, v.uniqueChildCode ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
        } else if (ds === 'SURVEILLANCE_SECURITY') {
          for (const [aType, countVal] of [
            ['AFP', v.afpCount],
            ['AEFI', v.aefiCount],
          ] as const) {
            if (countVal == null) continue;
            const exAlert = await tx.queryOne<Record<string, unknown>>(
              `SELECT * FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
              [reportId, aType]
            );
            if (exAlert) {
              await journal.updateAndJournal(
                'surveillance_alerts',
                exAlert,
                `UPDATE surveillance_alerts SET alert_count = $1, responsible_officer_name = $2, follow_up_notes = $3, updated_at = $4 WHERE id = $5`,
                [Number(countVal), nonBlankVal(v.responsibleOfficer, exAlert.responsible_officer_name), nonBlankVal(v.followUpNotes, exAlert.follow_up_notes), now, Number(exAlert.id)]
              );
              rowOperation = 'UPDATE';
            } else {
              await journal.insertAndJournal(
                'surveillance_alerts',
                `INSERT INTO surveillance_alerts (
                  daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type,
                  alert_count, reporting_date, status, responsible_officer_name, follow_up_notes, created_by, updated_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10,$11,$12)`,
                [reportId, campaign.id, cDay.id, geo.id, settlementId, aType, Number(countVal), cDay.campaign_date, v.responsibleOfficer ?? null, v.followUpNotes ?? null, opts.actorId, now]
              );
            }
          }
        }

        if (rowOperation === 'INSERT') insertedRows++;
        else updatedRows++;
      }
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Database synchronization failed.';
    await db.execute(
      `UPDATE excel_sync_jobs SET sync_status = 'FAILED', error_message = $1, completed_at = $2 WHERE id = $3`,
      [errMsg, new Date().toISOString(), opts.jobId]
    );
    throw err;
  }

  const finalStatus =
    failedRows > 0 || revalidated.counts.invalidRows > 0 || revalidated.counts.ambiguousRows > 0
      ? insertedRows + updatedRows > 0
        ? 'PARTIALLY_SYNCHRONIZED'
        : 'FAILED'
      : 'SUCCESSFULLY_SYNCHRONIZED';

  await db.execute(
    `UPDATE excel_sync_jobs SET
      sync_status = $1,
      inserted_rows = $2,
      updated_rows = $3,
      skipped_rows = $4,
      failed_rows = $5,
      completed_at = $6
     WHERE id = $7`,
    [finalStatus, insertedRows, updatedRows, skippedRows, failedRows, new Date().toISOString(), opts.jobId]
  );

  return {
    jobId: opts.jobId,
    syncStatus: finalStatus,
    insertedRows,
    updatedRows,
    skippedRows,
    failedRows,
    preImportBackupFile: backup.fileName,
  };
}

const ALLOWED_JOURNAL_TABLES = new Set([
  'campaign_targets',
  'daily_reports',
  'vaccination_records',
  'vaccine_inventory',
  'vaccine_transactions',
  'surveillance_alerts',
  'security_affected_areas',
  'zero_dose_records',
  'under_vaccinated_records',
  'vaccination_teams',
  'social_mobilization_records',
]);

export async function rollbackExcelSyncJob(
  db: DbClient,
  opts: { jobId: number; actorId: number }
): Promise<{ jobId: number; revertedInserts: number; revertedUpdates: number }> {
  const job = await db.queryOne<{ id: number; sync_status: string }>(
    `SELECT id, sync_status FROM excel_sync_jobs WHERE id = $1`,
    [opts.jobId]
  );
  if (!job) throw new Error('Sync job not found.');
  if (job.sync_status === 'ROLLED_BACK') {
    throw new Error('This synchronization job has already been rolled back.');
  }
  if (!['SUCCESSFULLY_SYNCHRONIZED', 'PARTIALLY_SYNCHRONIZED'].includes(job.sync_status)) {
    throw new Error(`Cannot rollback sync job in status ${job.sync_status}.`);
  }

  const changes = await db.query<{
    id: number;
    target_table: string;
    record_id: number;
    operation: 'INSERT' | 'UPDATE';
    before_row_json: string | null;
  }>(
    `SELECT id, target_table, record_id, operation, before_row_json
     FROM excel_sync_changes
     WHERE sync_job_id = $1 AND rolled_back = 0
     ORDER BY seq_order DESC, id DESC`,
    [opts.jobId]
  );

  let revertedInserts = 0;
  let revertedUpdates = 0;
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    for (const ch of changes) {
      if (!ALLOWED_JOURNAL_TABLES.has(ch.target_table)) continue;

      if (ch.operation === 'INSERT') {
        const res = await tx.execute(`DELETE FROM ${ch.target_table} WHERE id = $1`, [ch.record_id]);
        revertedInserts += res.rowCount;
      } else if (ch.operation === 'UPDATE' && ch.before_row_json) {
        const beforeRow = JSON.parse(ch.before_row_json) as Record<string, unknown>;
        const cols = Object.keys(beforeRow).filter((k) => k !== 'id' && /^[a-zA-Z0-9_]+$/.test(k));
        if (cols.length > 0) {
          const setSql = cols.map((c, idx) => `${c} = $${idx + 1}`).join(', ');
          const vals = cols.map((c) => (beforeRow[c] === undefined ? null : beforeRow[c]));
          const res = await tx.execute(`UPDATE ${ch.target_table} SET ${setSql} WHERE id = $${cols.length + 1}`, [
            ...vals,
            ch.record_id,
          ]);
          revertedUpdates += res.rowCount;
        }
      }
      await tx.execute(`UPDATE excel_sync_changes SET rolled_back = 1 WHERE id = $1`, [ch.id]);
    }

    await tx.execute(
      `UPDATE excel_sync_jobs SET sync_status = 'ROLLED_BACK', rolled_back_by = $1, rolled_back_at = $2 WHERE id = $3`,
      [opts.actorId, now, opts.jobId]
    );
  });

  return { jobId: opts.jobId, revertedInserts, revertedUpdates };
}

export function buildValidationErrorsCsv(errors: ValidationIssue[]): string {
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Worksheet', 'RowNumber', 'Severity', 'Code', 'Message'];
  const lines = [header.join(',')];
  for (const e of errors) {
    lines.push([esc(e.worksheet), esc(e.rowNumber), esc(e.severity), esc(e.code), esc(e.message)].join(','));
  }
  return lines.join('\n');
}

export function buildFailedRecordsCsv(
  failedRecords: Array<{ worksheet: string; rowNumber: number; errors: string[]; raw: Record<string, string> }>
): string {
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rawKeys = Array.from(
    new Set(failedRecords.flatMap((r) => Object.keys(r.raw || {}).filter((k) => k !== 'worksheet_name' && k !== 'source_row_number')))
  );
  const header = ['Worksheet', 'RowNumber', 'ValidationErrors', ...rawKeys];
  const lines = [header.map(esc).join(',')];
  for (const rec of failedRecords) {
    lines.push(
      [
        esc(rec.worksheet),
        esc(rec.rowNumber),
        esc((rec.errors || []).join(' | ')),
        ...rawKeys.map((k) => esc(rec.raw?.[k] ?? '')),
      ].join(',')
    );
  }
  return lines.join('\n');
}
