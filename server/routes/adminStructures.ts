import fs from 'node:fs';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  createAuthMiddleware,
  isNationalOrSuper,
  recordAuditLog,
  requirePermission,
  requireSuperAdmin,
} from '../middleware/auth.ts';
import {
  getAdminStructurePerspective,
  importNewStructureFromCsv,
  NEW_OROMIA_CSV_FILENAME,
  parseAndValidateAdminStructureCsv,
  resolveBundledNewStructureCsvPath,
  setAdminStructurePerspective,
} from '../services/adminStructureService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';
import { buildNewUnitScopeSql, normalizeLookupToken } from '../utils/newOromiaScope.ts';

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function normalizeStructureCode(raw: string): 'NEW_OROMIA' | 'OLD_OROMIA' | null {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'NEW' || up === 'NEW_OROMIA') return 'NEW_OROMIA';
  if (up === 'OLD' || up === 'OLD_OROMIA') return 'OLD_OROMIA';
  return null;
}

function normalizeNameForSuggestion(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\b(woreda|town|city|admin|administration|zone)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

export function createAdminStructuresRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);

  // 0. Exclusive NEW_OROMIA administrative structure perspective
  router.get('/perspective', asyncHandler(async (_req: Request, res: Response) => {
    const state = await getAdminStructurePerspective(db);
    res.json({ ...state, perspective: 'NEW', structureCode: 'NEW_OROMIA', lockedToNew: true });
  }));

  router.put('/perspective', requirePermission('campaign:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const saved = await setAdminStructurePerspective(db, 'NEW', actor.id);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'ADMIN_STRUCTURE_PERSPECTIVE_UPDATED',
      entityType: 'system_settings',
      afterState: { ...saved, lockedToNew: true },
      req,
    });
    res.json({ ok: true, ...saved, structureCode: 'NEW_OROMIA', lockedToNew: true });
  }));

  // 1. Overview of New & Old Oromia Administrative Structures
  router.get('/', asyncHandler(async (_req: Request, res: Response) => {
    const structures = await db.query<{
      id: number;
      code: string;
      name: string;
      description: string | null;
      version?: string | null;
      source_checksum?: string | null;
      is_system_preserved: number;
      is_active: number;
      updated_at: string;
    }>(`SELECT * FROM administrative_structures ORDER BY CASE WHEN code = 'NEW_OROMIA' THEN 0 ELSE 1 END, id`);

    const enriched = [];
    for (const st of structures) {
      const counts = await db.queryOne<{
        total_units: number;
        zones_count: number;
        administrations_count: number;
        woredas_distinct_count: number;
      }>(
        `SELECT COUNT(*) AS total_units,
                COUNT(DISTINCT zone_town_city) AS zones_count,
                COUNT(DISTINCT administration) AS administrations_count,
                COUNT(DISTINCT woreda_name) AS woredas_distinct_count
         FROM administrative_structure_units
         WHERE structure_id = $1 AND is_active = 1`,
        [st.id]
      );

      let mappedCount = Number(counts?.total_units || 0);
      let unmappedCount = 0;
      let unmatchedCount = 0;
      if (st.code === 'NEW_OROMIA') {
        const mCounts = await db.queryOne<{ confirmed: number; unmapped: number; unmatched: number }>(
          `SELECT SUM(CASE WHEN m.mapping_status = 'CONFIRMED' AND m.old_woreda_id IS NOT NULL THEN 1 ELSE 0 END) AS confirmed,
                  SUM(CASE WHEN COALESCE(m.mapping_status, 'UNMAPPED') = 'UNMAPPED' THEN 1 ELSE 0 END) AS unmapped,
                  SUM(CASE WHEN m.mapping_status = 'UNMATCHED' THEN 1 ELSE 0 END) AS unmatched
           FROM administrative_structure_units u
           LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
           WHERE u.structure_id = $1 AND u.is_active = 1`,
          [st.id]
        );
        mappedCount = Number(mCounts?.confirmed || 0);
        unmappedCount = Number(mCounts?.unmapped || 0);
        unmatchedCount = Number(mCounts?.unmatched || 0);
      }

      enriched.push({
        id: Number(st.id),
        code: st.code,
        shortCode: st.code === 'NEW_OROMIA' ? 'NEW' : 'OLD',
        name: st.name,
        description: st.description,
        version: st.version || (st.code === 'NEW_OROMIA' ? '2026.1' : 'OLD'),
        sourceChecksum: st.source_checksum || null,
        isSystemPreserved: Boolean(st.is_system_preserved),
        isActive: Boolean(st.is_active),
        updatedAt: st.updated_at,
        stats: {
          totalUnits: Number(counts?.total_units || 0),
          zonesCount: Number(counts?.zones_count || 0),
          administrationsCount: Number(counts?.administrations_count || 0),
          distinctWoredasCount: Number(counts?.woredas_distinct_count || 0),
          mappedCount,
          unmappedCount,
          unmatchedCount,
        },
      });
    }

    res.json({ structures: enriched });
  }));

  // 2. Super Admin comparison, duplicate check, and controlled mapping workspace
  router.get('/compare', requireSuperAdmin, asyncHandler(async (_req: Request, res: Response) => {
    const newStruct = await db.queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM administrative_structures WHERE code = 'NEW_OROMIA'`
    );
    const oldStruct = await db.queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM administrative_structures WHERE code = 'OLD_OROMIA'`
    );

    const newUnits = newStruct
      ? await db.query<{
          id: number;
          zone_town_city: string;
          administration: string;
          administration_full_name: string;
          woreda_name: string;
          display_order: number | null;
          mapping_status: string | null;
          old_woreda_id: number | null;
          mapping_notes: string | null;
          mapped_old_woreda_name: string | null;
          mapped_old_zone_name: string | null;
        }>(
          `SELECT u.id, u.zone_town_city, u.administration, u.administration_full_name, u.woreda_name,
                  u.display_order, COALESCE(m.mapping_status, 'UNMAPPED') AS mapping_status,
                  m.old_woreda_id, m.notes AS mapping_notes,
                  ow.name AS mapped_old_woreda_name, oz.name AS mapped_old_zone_name
           FROM administrative_structure_units u
           LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
           LEFT JOIN woredas ow ON ow.id = m.old_woreda_id
           LEFT JOIN zones oz ON oz.id = ow.zone_id
           WHERE u.structure_id = $1 AND u.is_active = 1
           ORDER BY COALESCE(u.display_order, 9999), u.zone_town_city, u.administration, u.woreda_name`,
          [newStruct.id]
        )
      : [];

    const oldWoredas = await db.query<{
      woreda_id: number;
      woreda_name: string;
      zone_id: number;
      zone_name: string;
      region_name: string;
    }>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE w.is_active = 1
       ORDER BY z.name, w.name`
    );

    const oldZones = await db.query<{ id: number; name: string; zone_type: string }>(
      `SELECT id, name, zone_type FROM zones WHERE is_active = 1 ORDER BY name`
    );

    // Build exact-normalized index strictly as optional suggestion for manual admin review (never auto-applied)
    const oldByNorm = new Map<string, typeof oldWoredas>();
    for (const ow of oldWoredas) {
      const key = normalizeNameForSuggestion(ow.woreda_name);
      const list = oldByNorm.get(key) ?? [];
      list.push(ow);
      oldByNorm.set(key, list);
    }

    const mappedOldWoredaIds = new Set(
      newUnits
        .filter((u) => u.mapping_status === 'CONFIRMED' && u.old_woreda_id != null)
        .map((u) => Number(u.old_woreda_id))
    );

    const woredaNameCount = new Map<string, typeof newUnits>();
    for (const u of newUnits) {
      const arr = woredaNameCount.get(u.woreda_name) ?? [];
      arr.push(u);
      woredaNameCount.set(u.woreda_name, arr);
    }

    const duplicateWoredasAcrossNew = Array.from(woredaNameCount.entries())
      .filter(([, arr]) => arr.length > 1)
      .map(([woredaName, occurrences]) => ({
        woredaName,
        occurrences: occurrences.map((o) => ({
          id: o.id,
          zoneTownCity: o.zone_town_city,
          administration: o.administration,
          administrationFullName: o.administration_full_name,
        })),
      }));

    const unitsWithSuggestions = newUnits.map((u) => {
      const norm = normalizeNameForSuggestion(u.woreda_name);
      const candidates = oldByNorm.get(norm) ?? [];
      const exactCandidate =
        candidates.length === 1
          ? {
              woredaId: candidates[0].woreda_id,
              woredaName: candidates[0].woreda_name,
              zoneName: candidates[0].zone_name,
            }
          : null;
      return {
        ...u,
        exactCandidate,
      };
    });

    const unmappedOldWoredas = oldWoredas.filter((ow) => !mappedOldWoredaIds.has(ow.woreda_id));

    res.json({
      summary: {
        newTotalUnits: newUnits.length,
        newZonesCount: new Set(newUnits.map((u) => u.zone_town_city)).size,
        newAdministrationsCount: new Set(newUnits.map((u) => u.administration)).size,
        newDistinctWoredasCount: woredaNameCount.size,
        oldZonesCount: oldZones.length,
        oldWoredasCount: oldWoredas.length,
        oldStructureUnitCount: oldStruct ? oldWoredas.length : 0,
        confirmedMappings: newUnits.filter((u) => u.mapping_status === 'CONFIRMED' && u.old_woreda_id != null).length,
        unmappedNewUnits: newUnits.filter((u) => u.mapping_status === 'UNMAPPED').length,
        unmatchedNewUnits: newUnits.filter((u) => u.mapping_status === 'UNMATCHED').length,
        unmappedOldWoredasCount: unmappedOldWoredas.length,
      },
      duplicateWoredasAcrossNew,
      newUnits: unitsWithSuggestions,
      oldWoredas,
      unmappedOldWoredas,
    });
  }));

  // 3. Import history for administrative structures (Super Admin only)
  router.get('/imports', requireSuperAdmin, asyncHandler(async (_req: Request, res: Response) => {
    const history = await db.query(
      `SELECT h.*, s.code AS structure_code, s.name AS structure_name,
              COALESCE(u.full_name, 'System Seed') AS imported_by_name
       FROM administrative_import_history h
       JOIN administrative_structures s ON s.id = h.structure_id
       LEFT JOIN users u ON u.id = h.imported_by
       ORDER BY h.created_at DESC, h.id DESC LIMIT 30`
    );
    res.json({ history });
  }));

  // 4. Validate New Oromia Structure CSV (without mutating DB)
  router.post(
    '/new/validate',
    requireSuperAdmin,
    csvUpload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      let rawCsv = '';
      let fileName = NEW_OROMIA_CSV_FILENAME;
      if (req.file) {
        rawCsv = req.file.buffer.toString('utf8');
        fileName = req.file.originalname;
      } else if (req.body?.useBundled) {
        const csvPath = resolveBundledNewStructureCsvPath();
        if (!fs.existsSync(csvPath)) {
          res.status(404).json({ detail: 'Bundled Oromia aligned CSV file not found on server.' });
          return;
        }
        rawCsv = fs.readFileSync(csvPath, 'utf8');
      } else {
        res.status(400).json({ detail: 'Provide a CSV file upload or set useBundled=true.' });
        return;
      }

      const report = parseAndValidateAdminStructureCsv(rawCsv, fileName);
      const { rows, ...summary } = report;
      res.json({
        validation: summary,
        previewRows: rows.slice(0, 30),
      });
    })
  );

  // 5. Import / Re-import New Oromia Structure CSV (preserves historical Old structure & confirmed mappings)
  router.post(
    '/new/import',
    requireSuperAdmin,
    csvUpload.single('file'),
    asyncHandler(async (req: Request, res: Response) => {
      const actor = req.authUser!;
      let rawCsv = '';
      let fileName = NEW_OROMIA_CSV_FILENAME;
      if (req.file) {
        rawCsv = req.file.buffer.toString('utf8');
        fileName = req.file.originalname;
      } else if (req.body?.useBundled) {
        const csvPath = resolveBundledNewStructureCsvPath();
        if (!fs.existsSync(csvPath)) {
          res.status(404).json({ detail: 'Bundled Oromia aligned CSV file not found on server.' });
          return;
        }
        rawCsv = fs.readFileSync(csvPath, 'utf8');
      } else {
        res.status(400).json({ detail: 'Provide a CSV file upload or set useBundled=true.' });
        return;
      }

      const result = await importNewStructureFromCsv(db, rawCsv, fileName, actor.id);

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: result.validation.ok ? 'ADMIN_STRUCTURE_CSV_IMPORTED' : 'ADMIN_STRUCTURE_CSV_IMPORT_FAILED',
        entityType: 'administrative_import_history',
        entityId: result.importHistoryId,
        afterState: {
          fileName,
          importedCount: result.importedCount,
          preservedMappingsCount: result.preservedMappingsCount,
          valid: result.validation.ok,
          errorRows: result.validation.errorRows,
        },
        req,
      });

      if (!result.validation.ok) {
        res.status(400).json({
          detail: `CSV validation failed with ${result.validation.errorRows} error(s). Existing records were preserved untouched.`,
          ...result,
        });
        return;
      }

      res.json({ ok: true, ...result });
    })
  );

  // 6. Controlled Mapping Save (explicit Super Admin review; never fuzzy auto-links)
  router.put('/mappings', requireSuperAdmin, asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { mappings } = req.body ?? {};
    if (!Array.isArray(mappings) || mappings.length === 0) {
      res.status(400).json({ detail: 'mappings array is required.' });
      return;
    }

    const newStruct = await db.queryOne<{ id: number }>(
      `SELECT id FROM administrative_structures WHERE code = 'NEW_OROMIA'`
    );
    if (!newStruct) {
      res.status(404).json({ detail: 'New Oromia Administrative Structure is not initialized.' });
      return;
    }

    const now = new Date().toISOString();
    let updatedCount = 0;

    try {
      await db.transaction(async (tx) => {
        for (const item of mappings) {
          const newUnitId = Number(item?.newUnitId);
          const status = String(item?.mappingStatus || 'UNMAPPED').toUpperCase();
          const oldWoredaId = item?.oldWoredaId != null && item.oldWoredaId !== '' ? Number(item.oldWoredaId) : null;
          const notes = item?.notes ? String(item.notes).trim() : null;

          if (!newUnitId || !['UNMAPPED', 'CONFIRMED', 'UNMATCHED'].includes(status)) {
            throw new Error(`Invalid mapping entry for newUnitId=${newUnitId}, status=${status}.`);
          }
          const unitRow = await tx.queryOne<{ id: number }>(
            `SELECT id FROM administrative_structure_units WHERE id = $1 AND structure_id = $2`,
            [newUnitId, newStruct.id]
          );
          if (!unitRow) {
            throw new Error(`New structure unit id=${newUnitId} not found.`);
          }
          if (status === 'CONFIRMED') {
            if (!oldWoredaId) {
              throw new Error(`An Old Woreda selection is required when confirming mapping for unit id=${newUnitId}.`);
            }
            const oldW = await tx.queryOne<{ id: number }>(`SELECT id FROM woredas WHERE id = $1`, [oldWoredaId]);
            if (!oldW) {
              throw new Error(`Old Woreda id=${oldWoredaId} not found.`);
            }
          }

          const existing = await tx.queryOne<{ id: number }>(
            `SELECT id FROM administrative_unit_mappings WHERE new_unit_id = $1`,
            [newUnitId]
          );
          if (existing) {
            await tx.execute(
              `UPDATE administrative_unit_mappings
               SET old_woreda_id = $1, mapping_status = $2, notes = $3, mapped_by = $4, updated_at = $5
               WHERE id = $6`,
              [status === 'CONFIRMED' ? oldWoredaId : null, status, notes, actor.id, now, existing.id]
            );
          } else {
            await tx.execute(
              `INSERT INTO administrative_unit_mappings (new_unit_id, old_woreda_id, mapping_status, notes, mapped_by, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $6)`,
              [newUnitId, status === 'CONFIRMED' ? oldWoredaId : null, status, notes, actor.id, now]
            );
          }
          updatedCount++;
        }
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Failed to update administrative mappings.' });
      return;
    }

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'ADMIN_STRUCTURE_MAPPING_UPDATED',
      entityType: 'administrative_unit_mappings',
      afterState: { updatedCount },
      req,
    });

    res.json({ ok: true, updatedCount });
  }));

  // 7. Hierarchy listing for either NEW or OLD administrative structure
  router.get('/:code/hierarchy', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const canonicalCode = normalizeStructureCode(String(req.params.code || ''));
    if (!canonicalCode) {
      res.status(400).json({ detail: 'Invalid structure code. Use NEW or OLD.' });
      return;
    }

    const structure = await db.queryOne<{
      id: number;
      code: string;
      name: string;
      description: string | null;
      is_system_preserved: number;
    }>(`SELECT id, code, name, description, is_system_preserved FROM administrative_structures WHERE code = $1`, [canonicalCode]);
    if (!structure) {
      res.status(404).json({ detail: `Structure ${canonicalCode} not found.` });
      return;
    }

    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;

    if (canonicalCode === 'OLD_OROMIA') {
      const params: unknown[] = [structure.id];
      let idx = 2;
      let where = `asu.structure_id = $1 AND asu.is_active = 1`;
      if (zoneTownCity) {
        where += ` AND asu.zone_town_city = $${idx++}`;
        params.push(zoneTownCity);
      }
      if (administration) {
        where += ` AND asu.administration = $${idx++}`;
        params.push(administration);
      }
      const scope = buildWoredaScopeFilter(user, idx, 'asu.old_woreda_id', 'asu.old_zone_id', 'oz.region_id');

      const units = await db.query<Record<string, unknown>>(
        `SELECT asu.id, asu.zone_town_city, asu.administration, asu.administration_full_name, asu.woreda_name,
                asu.old_zone_id, asu.old_woreda_id, 'CONFIRMED' AS mapping_status,
                oz.name AS old_zone_name, ow.name AS old_woreda_name
         FROM administrative_structure_units asu
         LEFT JOIN woredas ow ON ow.id = asu.old_woreda_id
         LEFT JOIN zones oz ON oz.id = asu.old_zone_id
         WHERE ${where} AND ${scope.sql}
         ORDER BY asu.zone_town_city, COALESCE(asu.display_order, 9999), asu.woreda_name`,
        [...params, ...scope.params]
      );

      const zoneTownCities = Array.from(new Set(units.map((u) => String(u.zone_town_city)))).sort();
      const administrations = Array.from(
        new Map(
          units.map((u) => [String(u.administration), { code: String(u.administration), fullName: String(u.administration_full_name), zoneTownCity: String(u.zone_town_city) }])
        ).values()
      );

      res.json({ structure, units, zoneTownCities, administrations });
      return;
    }

    // NEW_OROMIA with direct backend RBAC scope enforcement and case-insensitive search
    const search = req.query.search ? String(req.query.search).trim() : '';
    const params: unknown[] = [structure.id];
    let idx = 2;
    let where = `asu.structure_id = $1 AND asu.is_active = 1`;
    if (zoneTownCity) {
      where += ` AND LOWER(asu.zone_town_city) = LOWER($${idx++})`;
      params.push(zoneTownCity);
    }
    if (administration) {
      where += ` AND (LOWER(asu.administration) = LOWER($${idx++}) OR LOWER(asu.administration_full_name) = LOWER($${idx - 1}))`;
      params.push(administration);
    }

    let scopeSql = '1=1';
    let scopeParams: unknown[] = [];
    if (!isNationalOrSuper(user)) {
      const scope = buildNewUnitScopeSql(user, idx, 'asu');
      scopeSql = scope.sql;
      scopeParams = scope.params;
    }

    const rawUnits = await db.query<Record<string, unknown>>(
      `SELECT asu.id, asu.zone_town_city, asu.administration, asu.administration_full_name, asu.woreda_name,
              asu.display_order, COALESCE(m.mapping_status, 'UNMAPPED') AS mapping_status,
              m.old_woreda_id, ow.name AS mapped_old_woreda_name, oz.name AS mapped_old_zone_name
       FROM administrative_structure_units asu
       LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = asu.id
       LEFT JOIN woredas ow ON ow.id = m.old_woreda_id
       LEFT JOIN zones oz ON oz.id = ow.zone_id
       WHERE ${where} AND ${scopeSql}
       ORDER BY COALESCE(asu.display_order, 9999), asu.zone_town_city, asu.administration, asu.woreda_name`,
      [...params, ...scopeParams]
    );

    const searchNorm = normalizeLookupToken(search);
    const units = searchNorm
      ? rawUnits.filter((u) =>
          normalizeLookupToken(
            `${u.zone_town_city} ${u.administration} ${u.administration_full_name} ${u.woreda_name}`
          ).includes(searchNorm)
        )
      : rawUnits;

    const zoneTownCities = Array.from(new Set(units.map((u) => String(u.zone_town_city)))).sort();
    const administrations = Array.from(
      new Map(
        units.map((u) => [
          `${u.zone_town_city}|||${u.administration}`,
          {
            code: String(u.administration),
            fullName: String(u.administration_full_name),
            zoneTownCity: String(u.zone_town_city),
          },
        ])
      ).values()
    ).sort((a, b) => a.fullName.localeCompare(b.fullName));

    res.json({ structure, units, zoneTownCities, administrations });
  }));

  return router;
}
