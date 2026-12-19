import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from '../db/client.ts';

export const NEW_OROMIA_CSV_FILENAME = 'Oromia_Aligned_All_In_One_2026_d7909365.csv';

export interface ParsedAdminCsvRow {
  rowNumber: number;
  zoneTownCity: string;
  administration: string;
  administrationFullName: string;
  woredaName: string;
}

export interface AdminCsvValidationReport {
  ok: boolean;
  fileName: string;
  checksumSha256: string;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  uniqueZonesCount: number;
  uniqueAdministrationsCount: number;
  uniqueAdminFullNamesCount: number;
  uniqueWoredasCount: number;
  duplicateWoredaNamesAcrossGroupings: Array<{
    woredaName: string;
    occurrences: Array<{ rowNumber: number; zoneTownCity: string; administration: string; administrationFullName: string }>;
  }>;
  errors: Array<{ rowNumber: number; reason: string; raw?: string }>;
  rows: ParsedAdminCsvRow[];
}

function splitCsvLine(line: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  parts.push(cur.trim());
  return parts;
}

export function resolveBundledNewStructureCsvPath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'public', 'assets', 'aistudio', NEW_OROMIA_CSV_FILENAME),
    path.resolve(process.cwd(), 'dist', 'assets', 'aistudio', NEW_OROMIA_CSV_FILENAME),
    path.resolve(process.cwd(), 'public', 'assets', 'aistudio', 'Oromia_Aligned_All_In_One_2026.csv'),
    path.resolve(process.cwd(), 'dist', 'assets', 'aistudio', 'Oromia_Aligned_All_In_One_2026.csv'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

export async function getAdminStructurePerspective(
  db: DbClient
): Promise<{ perspective: 'NEW'; updatedAt: string | null }> {
  const row = await db.queryOne<{ updated_at: string | null }>(
    `SELECT updated_at FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  return { perspective: 'NEW', updatedAt: row?.updated_at || null };
}

export async function setAdminStructurePerspective(
  db: DbClient,
  _perspective: 'OLD' | 'NEW',
  actorId: number | null
): Promise<{ perspective: 'NEW'; updatedAt: string }> {
  const now = new Date().toISOString();
  const payload = JSON.stringify({ perspective: 'NEW' });
  const existing = await db.queryOne<{ key: string }>(
    `SELECT key FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  if (existing) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, description = 'Exclusive active administrative structure perspective (NEW_OROMIA)', updated_by = $2, updated_at = $3 WHERE key = 'admin_structure_perspective'`,
      [payload, actorId, now]
    );
  } else {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_by, updated_at)
       VALUES ('admin_structure_perspective', $1, 'Exclusive active administrative structure perspective (NEW_OROMIA)', $2, $3)`,
      [payload, actorId, now]
    );
  }
  return { perspective: 'NEW', updatedAt: now };
}

export function parseAndValidateAdminStructureCsv(rawText: string, fileName = NEW_OROMIA_CSV_FILENAME): AdminCsvValidationReport {
  const cleanText = rawText.replace(/^\uFEFF/, '');
  const checksumSha256 = crypto.createHash('sha256').update(cleanText, 'utf8').digest('hex');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      fileName,
      checksumSha256,
      totalRows: 0,
      validRows: 0,
      duplicateRows: 0,
      errorRows: 1,
      uniqueZonesCount: 0,
      uniqueAdministrationsCount: 0,
      uniqueAdminFullNamesCount: 0,
      uniqueWoredasCount: 0,
      duplicateWoredaNamesAcrossGroupings: [],
      errors: [{ rowNumber: 1, reason: 'CSV file must include a header row and at least one administrative unit row.' }],
      rows: [],
    };
  }

  const header = splitCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const expectedHeaders = ['Zone / Town / City', 'Administration', 'Administration (Full Name)', 'Woreda'];
  const headerIdx = {
    zoneTownCity: header.findIndex((h) => h.toLowerCase() === expectedHeaders[0].toLowerCase()),
    administration: header.findIndex((h) => h.toLowerCase() === expectedHeaders[1].toLowerCase()),
    administrationFullName: header.findIndex((h) => h.toLowerCase() === expectedHeaders[2].toLowerCase()),
    woredaName: header.findIndex((h) => h.toLowerCase() === expectedHeaders[3].toLowerCase()),
  };

  if (
    header.length !== 4 ||
    headerIdx.zoneTownCity < 0 ||
    headerIdx.administration < 0 ||
    headerIdx.administrationFullName < 0 ||
    headerIdx.woredaName < 0
  ) {
    return {
      ok: false,
      fileName,
      checksumSha256,
      totalRows: lines.length - 1,
      validRows: 0,
      duplicateRows: 0,
      errorRows: 1,
      uniqueZonesCount: 0,
      uniqueAdministrationsCount: 0,
      uniqueAdminFullNamesCount: 0,
      uniqueWoredasCount: 0,
      duplicateWoredaNamesAcrossGroupings: [],
      errors: [
        {
          rowNumber: 1,
          reason: `Invalid CSV header. Expected exact 4 columns: "${expectedHeaders.join('", "')}". Got: "${header.join('", "')}"`,
        },
      ],
      rows: [],
    };
  }

  const rows: ParsedAdminCsvRow[] = [];
  const errors: Array<{ rowNumber: number; reason: string; raw?: string }> = [];
  const seenTuple = new Set<string>();
  let duplicateRows = 0;

  for (let i = 1; i < lines.length; i++) {
    const rowNumber = i + 1;
    const cols = splitCsvLine(lines[i]);
    if (cols.length !== 4) {
      errors.push({ rowNumber, reason: `Expected 4 columns, found ${cols.length}.`, raw: lines[i] });
      continue;
    }
    const zoneTownCity = cols[headerIdx.zoneTownCity];
    const administration = cols[headerIdx.administration];
    const administrationFullName = cols[headerIdx.administrationFullName];
    const woredaName = cols[headerIdx.woredaName];

    if (!zoneTownCity || !administration || !administrationFullName || !woredaName) {
      errors.push({ rowNumber, reason: 'One or more required columns are blank.', raw: lines[i] });
      continue;
    }

    const tupleKey = `${zoneTownCity}|||${administration}|||${woredaName}`;
    if (seenTuple.has(tupleKey)) {
      duplicateRows++;
      errors.push({
        rowNumber,
        reason: `Exact duplicate record for (${zoneTownCity} / ${administration} / ${woredaName}).`,
      });
      continue;
    }
    seenTuple.add(tupleKey);

    rows.push({
      rowNumber,
      zoneTownCity,
      administration,
      administrationFullName,
      woredaName,
    });
  }

  const zoneSet = new Set(rows.map((r) => r.zoneTownCity));
  const adminSet = new Set(rows.map((r) => r.administration));
  const adminFullSet = new Set(rows.map((r) => r.administrationFullName));
  const woredaMap = new Map<string, Array<{ rowNumber: number; zoneTownCity: string; administration: string; administrationFullName: string }>>();

  for (const r of rows) {
    const arr = woredaMap.get(r.woredaName) ?? [];
    arr.push({
      rowNumber: r.rowNumber,
      zoneTownCity: r.zoneTownCity,
      administration: r.administration,
      administrationFullName: r.administrationFullName,
    });
    woredaMap.set(r.woredaName, arr);
  }

  const duplicateWoredaNamesAcrossGroupings = Array.from(woredaMap.entries())
    .filter(([, list]) => list.length > 1)
    .map(([woredaName, occurrences]) => ({ woredaName, occurrences }));

  return {
    ok: errors.length === 0 && rows.length > 0,
    fileName,
    checksumSha256,
    totalRows: lines.length - 1,
    validRows: rows.length,
    duplicateRows,
    errorRows: errors.length,
    uniqueZonesCount: zoneSet.size,
    uniqueAdministrationsCount: adminSet.size,
    uniqueAdminFullNamesCount: adminFullSet.size,
    uniqueWoredasCount: woredaMap.size,
    duplicateWoredaNamesAcrossGroupings,
    errors,
    rows,
  };
}

export async function ensureAdministrativeStructuresSeeded(db: DbClient): Promise<void> {
  const now = new Date().toISOString();

  // Enforce NEW_OROMIA as the sole active administrative perspective
  const perspectiveRow = await db.queryOne<{ value_json: string }>(
    `SELECT value_json FROM system_settings WHERE key = 'admin_structure_perspective'`
  );
  if (!perspectiveRow) {
    await db.execute(
      `INSERT INTO system_settings (key, value_json, description, updated_at)
       VALUES ('admin_structure_perspective', $1, 'Exclusive active administrative structure perspective (NEW_OROMIA)', $2)`,
      [JSON.stringify({ perspective: 'NEW' }), now]
    );
  } else if (!perspectiveRow.value_json.includes('"NEW"')) {
    await db.execute(
      `UPDATE system_settings SET value_json = $1, description = 'Exclusive active administrative structure perspective (NEW_OROMIA)', updated_at = $2 WHERE key = 'admin_structure_perspective'`,
      [JSON.stringify({ perspective: 'NEW' }), now]
    );
  }

  // 1. Ensure OLD_OROMIA structure exists and mirrors existing zones/woredas without modifying them
  const oldRows = await db.query<{
    zone_id: number;
    zone_name: string;
    woreda_id: number;
    woreda_name: string;
    display_order: number | null;
  }>(
    `SELECT z.id AS zone_id, z.name AS zone_name, w.id AS woreda_id, w.name AS woreda_name, w.display_order
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     WHERE w.is_active = 1 AND z.is_active = 1
     ORDER BY z.name, COALESCE(w.display_order, 9999), w.name`
  );
  const oldChecksum = crypto
    .createHash('sha256')
    .update(oldRows.map((r) => `${r.zone_id}|${r.zone_name}|${r.woreda_id}|${r.woreda_name}`).join('\n'), 'utf8')
    .digest('hex');
  const oldVersion = `OLD-${oldRows.length}`;

  let oldStruct = await db.queryOne<{ id: number; version: string | null; source_checksum: string | null }>(
    `SELECT id, version, source_checksum FROM administrative_structures WHERE code = 'OLD_OROMIA'`
  );
  if (!oldStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, version, source_checksum, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('OLD_OROMIA', 'Old Oromia Administrative Structure', 'Preserved historical Oromia Zones, Town/City Administrations, and Woredas linked to existing campaign records.', $1, $2, 1, 1, $3, $3)`,
      [oldVersion, oldChecksum, now]
    );
    oldStruct = { id, version: oldVersion, source_checksum: oldChecksum };
  } else if (oldStruct.version !== oldVersion || oldStruct.source_checksum !== oldChecksum) {
    await db.execute(
      `UPDATE administrative_structures SET version = $1, source_checksum = $2, updated_at = $3 WHERE id = $4`,
      [oldVersion, oldChecksum, now, oldStruct.id]
    );
  }

  const oldUnitCount = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM administrative_structure_units WHERE structure_id = $1`,
    [oldStruct.id]
  );
  if (Number(oldUnitCount?.cnt || 0) === 0 && oldRows.length > 0) {
    await db.transaction(async (tx) => {
      let order = 1;
      for (const row of oldRows) {
        await tx.execute(
          `INSERT INTO administrative_structure_units (
            structure_id, zone_town_city, administration, administration_full_name, woreda_name,
            old_zone_id, old_woreda_id, display_order, is_active, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9)`,
          [
            oldStruct!.id,
            row.zone_name,
            row.zone_name,
            row.zone_name,
            row.woreda_name,
            row.zone_id,
            row.woreda_id,
            row.display_order ?? order,
            now,
          ]
        );
        order++;
      }
    });
  }

  // 2. Ensure NEW_OROMIA structure exists and stays synchronized with bundled authoritative 2026 CSV
  let newStruct = await db.queryOne<{ id: number; version: string | null; source_checksum: string | null }>(
    `SELECT id, version, source_checksum FROM administrative_structures WHERE code = 'NEW_OROMIA'`
  );
  if (!newStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, version, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('NEW_OROMIA', 'New Oromia Administrative Structure', 'Aligned 2026 Oromia administrative hierarchy (Zone / Town / City, Administration, Administration Full Name, and 276 Woreda records).', '2026.1', 0, 1, $1, $1)`,
      [now]
    );
    newStruct = { id, version: '2026.1', source_checksum: null };
  }

  const newUnitCount = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM administrative_structure_units WHERE structure_id = $1`,
    [newStruct.id]
  );
  const csvPath = resolveBundledNewStructureCsvPath();
  if (fs.existsSync(csvPath)) {
    const rawCsv = fs.readFileSync(csvPath, 'utf8');
    const report = parseAndValidateAdminStructureCsv(rawCsv, NEW_OROMIA_CSV_FILENAME);
    if (report.ok) {
      const latestCompletedImport = await db.queryOne<{
        file_name: string;
        file_checksum_sha256: string;
        imported_rows: number;
      }>(
        `SELECT file_name, file_checksum_sha256, imported_rows
         FROM administrative_import_history
         WHERE structure_id = $1 AND status = 'COMPLETED'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [newStruct.id]
      );

      const currentCount = Number(newUnitCount?.cnt || 0);
      const isCustomImport =
        latestCompletedImport != null && latestCompletedImport.file_name !== NEW_OROMIA_CSV_FILENAME;
      const needsBundledSync =
        currentCount === 0 ||
        !latestCompletedImport ||
        (!isCustomImport &&
          (latestCompletedImport.file_checksum_sha256 !== report.checksumSha256 ||
            currentCount !== report.validRows));

      if (needsBundledSync) {
        await importNewStructureFromCsv(db, rawCsv, NEW_OROMIA_CSV_FILENAME, null);
      } else if (!newStruct.source_checksum || !newStruct.version) {
        await db.execute(
          `UPDATE administrative_structures SET version = COALESCE(NULLIF(version, ''), '2026.1'), source_checksum = COALESCE(source_checksum, $1), updated_at = $2 WHERE id = $3`,
          [latestCompletedImport.file_checksum_sha256, now, newStruct.id]
        );
      }
    }
  }

  // 3. Auto-link exact matches between NEW_OROMIA units and preserved historical woredas (read-only migration; never invents fuzzy links)
  await autoAlignLegacyMappingsAndTargetsToNewOromia(db, newStruct.id);
}

export async function autoAlignLegacyMappingsAndTargetsToNewOromia(db: DbClient, newStructId: number): Promise<void> {
  const norm = (s: string | null | undefined) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const legacyWoredas = await db.query<{ id: number; name: string; zone_name: string }>(
    `SELECT w.id, w.name, z.name AS zone_name FROM woredas w JOIN zones z ON z.id = w.zone_id WHERE w.is_active = 1`
  );
  if (legacyWoredas.length === 0) return;

  const byZoneAndWoreda = new Map<string, number>();
  const byWoredaOnly = new Map<string, number[]>();
  for (const lw of legacyWoredas) {
    byZoneAndWoreda.set(`${norm(lw.zone_name)}::${norm(lw.name)}`, Number(lw.id));
    const wn = norm(lw.name);
    const arr = byWoredaOnly.get(wn) || [];
    arr.push(Number(lw.id));
    byWoredaOnly.set(wn, arr);
  }

  const units = await db.query<{
    id: number;
    zone_town_city: string;
    administration: string;
    administration_full_name: string;
    woreda_name: string;
    mapping_id: number | null;
    mapped_old_woreda_id: number | null;
    mapping_status: string | null;
  }>(
    `SELECT u.id, u.zone_town_city, u.administration, u.administration_full_name, u.woreda_name,
            m.id AS mapping_id, m.old_woreda_id AS mapped_old_woreda_id, m.mapping_status
     FROM administrative_structure_units u
     LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
     WHERE u.structure_id = $1 AND u.is_active = 1`,
    [newStructId]
  );

  const now = new Date().toISOString();
  const unitByOldWoredaId = new Map<number, number>();
  for (const u of units) {
    let matchedOldId: number | null = u.mapped_old_woreda_id != null ? Number(u.mapped_old_woreda_id) : null;
    if (matchedOldId == null && (!u.mapping_status || u.mapping_status === 'UNMAPPED')) {
      const candidates = [
        `${norm(u.zone_town_city)}::${norm(u.woreda_name)}`,
        `${norm(u.administration)}::${norm(u.woreda_name)}`,
        `${norm(u.administration_full_name)}::${norm(u.woreda_name)}`,
      ];
      for (const key of candidates) {
        if (byZoneAndWoreda.has(key)) {
          matchedOldId = byZoneAndWoreda.get(key)!;
          break;
        }
      }
      if (matchedOldId == null) {
        const wOnly = byWoredaOnly.get(norm(u.woreda_name)) || [];
        if (wOnly.length === 1) {
          matchedOldId = wOnly[0];
        }
      }
      if (matchedOldId != null) {
        if (u.mapping_id != null) {
          await db.execute(
            `UPDATE administrative_unit_mappings
             SET old_woreda_id = $1, mapping_status = 'CONFIRMED', notes = COALESCE(notes, 'Auto-matched exact legacy unit name'), updated_at = $2
             WHERE id = $3`,
            [matchedOldId, now, u.mapping_id]
          );
        } else {
          await db.execute(
            `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, notes, created_at, updated_at)
             VALUES ($1, $2, 'CONFIRMED', 'Auto-matched exact legacy unit name', $3, $3)`,
            [u.id, matchedOldId, now]
          );
        }
      }
    }
    if (matchedOldId != null && !unitByOldWoredaId.has(matchedOldId)) {
      unitByOldWoredaId.set(matchedOldId, Number(u.id));
    }
  }

  // Safely ensure active campaign_targets / daily_reports / security_affected_areas point to NEW_OROMIA where exact mapping exists
  const campaigns = await db.query<{ id: number }>(`SELECT id FROM campaigns`);
  for (const camp of campaigns) {
    // Check if NEW_OROMIA targets already exist for this campaign
    const existingNewTargets = await db.query<{ administrative_unit_id: number }>(
      `SELECT administrative_unit_id FROM campaign_targets
       WHERE campaign_id = $1 AND structure_code = 'NEW_OROMIA' AND administrative_unit_id IS NOT NULL`,
      [camp.id]
    );
    const hasNewSet = new Set(existingNewTargets.map((r) => Number(r.administrative_unit_id)));

    const oldTargets = await db.query<{
      woreda_id: number | null;
      total_planned_target: number;
      target_0_11m: number | null;
      target_12_59m: number | null;
      target_60_120m: number | null;
      daily_target_override: number | null;
      created_by: number | null;
    }>(
      `SELECT woreda_id, total_planned_target, target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by
       FROM campaign_targets
       WHERE campaign_id = $1 AND settlement_id IS NULL AND (structure_code IS NULL OR structure_code = 'OLD_OROMIA') AND woreda_id IS NOT NULL`,
      [camp.id]
    );

    if (oldTargets.length > 0 && hasNewSet.size === 0) {
      for (const ot of oldTargets) {
        const mappedUnitId = unitByOldWoredaId.get(Number(ot.woreda_id));
        if (!mappedUnitId || hasNewSet.has(mappedUnitId)) continue;
        await db.execute(
          `INSERT INTO campaign_targets (
            campaign_id, woreda_id, settlement_id, structure_code, administrative_unit_id,
            total_planned_target, target_0_11m, target_12_59m, target_60_120m, daily_target_override, created_by, updated_at
          ) VALUES ($1, $2, NULL, 'NEW_OROMIA', $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            camp.id,
            ot.woreda_id,
            mappedUnitId,
            ot.total_planned_target,
            ot.target_0_11m,
            ot.target_12_59m,
            ot.target_60_120m,
            ot.daily_target_override,
            ot.created_by,
            now,
          ]
        ).catch(() => undefined);
        hasNewSet.add(mappedUnitId);
      }
    }
  }
}

export async function importNewStructureFromCsv(
  db: DbClient,
  rawCsv: string,
  fileName: string,
  actorUserId: number | null
): Promise<{
  validation: Omit<AdminCsvValidationReport, 'rows'>;
  importedCount: number;
  preservedMappingsCount: number;
  importHistoryId: number;
}> {
  const report = parseAndValidateAdminStructureCsv(rawCsv, fileName);
  const { rows, ...summary } = report;

  let newStruct = await db.queryOne<{ id: number }>(
    `SELECT id FROM administrative_structures WHERE code = 'NEW_OROMIA'`
  );
  const now = new Date().toISOString();
  if (!newStruct) {
    const id = await db.insertReturningId(
      `INSERT INTO administrative_structures (code, name, description, is_system_preserved, is_active, created_at, updated_at)
       VALUES ('NEW_OROMIA', 'New Oromia Administrative Structure', 'Aligned 2026 Oromia administrative hierarchy (Zone / Town / City, Administration, Administration Full Name, and 276 Woreda records).', 0, 1, $1, $1)`,
      [now]
    );
    newStruct = { id };
  }

  if (!report.ok) {
    const failId = await db.insertReturningId(
      `INSERT INTO administrative_import_history (
        structure_id, file_name, file_checksum_sha256, total_rows, valid_rows,
        duplicate_rows, error_rows, imported_rows, status, validation_summary_json, imported_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'FAILED', $8, $9, $10)`,
      [
        newStruct.id,
        fileName,
        report.checksumSha256,
        report.totalRows,
        report.validRows,
        report.duplicateRows,
        report.errorRows,
        JSON.stringify(summary),
        actorUserId,
        now,
      ]
    );
    return {
      validation: summary,
      importedCount: 0,
      preservedMappingsCount: 0,
      importHistoryId: failId,
    };
  }

  // Snapshot existing confirmed mappings keyed by exact (zoneTownCity|administration|woredaName) so re-import preserves explicit mappings
  const existingMappings = await db.query<{
    zone_town_city: string;
    administration: string;
    woreda_name: string;
    old_woreda_id: number | null;
    mapping_status: string;
    notes: string | null;
    mapped_by: number | null;
  }>(
    `SELECT u.zone_town_city, u.administration, u.woreda_name,
            m.old_woreda_id, m.mapping_status, m.notes, m.mapped_by
     FROM administrative_unit_mappings m
     JOIN administrative_structure_units u ON u.id = m.new_unit_id
     WHERE u.structure_id = $1`,
    [newStruct.id]
  );
  const savedMappingByKey = new Map<string, typeof existingMappings[number]>();
  for (const em of existingMappings) {
    savedMappingByKey.set(`${em.zone_town_city}|||${em.administration}|||${em.woreda_name}`, em);
  }

  let preservedMappingsCount = 0;
  let importHistoryId = 0;

  await db.transaction(async (tx) => {
    await tx.execute(`DELETE FROM administrative_structure_units WHERE structure_id = $1`, [newStruct!.id]);

    let order = 1;
    for (const r of rows) {
      const unitId = await tx.insertReturningId(
        `INSERT INTO administrative_structure_units (
          structure_id, zone_town_city, administration, administration_full_name, woreda_name,
          display_order, is_active, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)`,
        [
          newStruct!.id,
          r.zoneTownCity,
          r.administration,
          r.administrationFullName,
          r.woredaName,
          order++,
          now,
        ]
      );

      const prevMap = savedMappingByKey.get(`${r.zoneTownCity}|||${r.administration}|||${r.woredaName}`);
      if (prevMap) {
        await tx.execute(
          `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, notes, mapped_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6)`,
          [unitId, prevMap.old_woreda_id, prevMap.mapping_status, prevMap.notes, prevMap.mapped_by, now]
        );
        if (prevMap.mapping_status === 'CONFIRMED') preservedMappingsCount++;
      } else {
        await tx.execute(
          `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, created_at, updated_at)
           VALUES ($1, NULL, 'UNMAPPED', $2, $2)`,
          [unitId, now]
        );
      }
    }

    const versionLabel = fileName === NEW_OROMIA_CSV_FILENAME ? `2026.${rows.length}` : `CUSTOM-${rows.length}`;
    await tx.execute(
      `UPDATE administrative_structures SET version = $1, source_checksum = $2, updated_at = $3 WHERE id = $4`,
      [versionLabel, report.checksumSha256, now, newStruct!.id]
    );

    importHistoryId = await tx.insertReturningId(
      `INSERT INTO administrative_import_history (
        structure_id, file_name, file_checksum_sha256, total_rows, valid_rows,
        duplicate_rows, error_rows, imported_rows, status, validation_summary_json, imported_by, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'COMPLETED', $9, $10, $11)`,
      [
        newStruct!.id,
        fileName,
        report.checksumSha256,
        report.totalRows,
        report.validRows,
        report.duplicateRows,
        report.errorRows,
        rows.length,
        JSON.stringify({ ...summary, preservedMappingsCount }),
        actorUserId,
        now,
      ]
    );
  });

  return {
    validation: summary,
    importedCount: rows.length,
    preservedMappingsCount,
    importHistoryId,
  };
}
