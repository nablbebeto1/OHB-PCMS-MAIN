import fs from 'node:fs';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, recordAuditLog, requireSuperAdmin } from '../middleware/auth.ts';
import { sha256Hex } from '../utils/security.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';
import {
  DATASET_DEFINITIONS,
  validateUploadMagicBytes,
  type ConflictMode,
  type DatasetType,
  type TargetReportStatus,
} from '../services/excelSyncDatasets.ts';
import {
  buildFailedRecordsCsv,
  buildValidationErrorsCsv,
  confirmExcelSyncJob,
  createInitialSyncJob,
  generateOfficialTemplateWorkbook,
  resolveSafeSyncFilePath,
  rollbackExcelSyncJob,
  validateSyncJob,
  type ValidationIssue,
} from '../services/excelSyncService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

const maxUploadMb = Math.max(5, Math.min(50, Number(process.env.MAX_UPLOAD_SIZE_MB || 25)));

const syncUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUploadMb * 1024 * 1024 },
});

export function createExcelSyncRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);

  // Strictly restricted to SUPER_ADMIN only
  router.use(requireAuth);
  router.use(requireSuperAdmin);

  router.get('/datasets', (_req: Request, res: Response) => {
    res.json({ datasets: Object.values(DATASET_DEFINITIONS) });
  });

  router.get('/templates/:datasetType', asyncHandler(async (req: Request, res: Response) => {
    const datasetType = String(req.params.datasetType || '').trim() as DatasetType;
    if (!DATASET_DEFINITIONS[datasetType]) {
      res.status(400).json({ detail: 'Unknown dataset template requested.' });
      return;
    }
    const buf = await generateOfficialTemplateWorkbook(db, datasetType);
    const fname = `OHB_PCMS_Template_${datasetType}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(buf);
  }));

  router.get('/jobs', asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await db.query<Record<string, unknown>>(
      `SELECT j.*,
              c.name AS campaign_name,
              c.code AS campaign_code,
              c.round_label,
              u1.full_name AS uploaded_by_name,
              u1.username AS uploaded_by_username,
              u2.full_name AS confirmed_by_name,
              u3.full_name AS rolled_back_by_name
       FROM excel_sync_jobs j
       LEFT JOIN campaigns c ON c.id = j.campaign_id
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       LEFT JOIN users u3 ON u3.id = j.rolled_back_by
       ORDER BY j.created_at DESC, j.id DESC
       LIMIT 100`
    );

    res.json({
      jobs: jobs.map((j) => ({
        ...j,
        selected_worksheets: JSON.parse(String(j.selected_worksheets_json || '[]')),
        mapping: JSON.parse(String(j.mapping_json || '{}')),
        validation_summary: JSON.parse(String(j.validation_summary_json || '{}')),
      })),
    });
  }));

  router.get('/jobs/:id', asyncHandler(async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const job = await db.queryOne<Record<string, unknown>>(
      `SELECT j.*,
              c.name AS campaign_name,
              c.round_label,
              u1.full_name AS uploaded_by_name,
              u2.full_name AS confirmed_by_name,
              u3.full_name AS rolled_back_by_name
       FROM excel_sync_jobs j
       LEFT JOIN campaigns c ON c.id = j.campaign_id
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       LEFT JOIN users u3 ON u3.id = j.rolled_back_by
       WHERE j.id = $1`,
      [id]
    );
    if (!job) {
      res.status(404).json({ detail: 'Excel sync job not found.' });
      return;
    }

    res.json({
      job: {
        ...job,
        selected_worksheets: JSON.parse(String(job.selected_worksheets_json || '[]')),
        mapping: JSON.parse(String(job.mapping_json || '{}')),
        validation_summary: JSON.parse(String(job.validation_summary_json || '{}')),
        validation_errors: JSON.parse(String(job.validation_errors_json || '[]')),
        failed_records: JSON.parse(String(job.failed_records_json || '[]')),
      },
    });
  }));

  router.post('/upload', syncUpload.single('file'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const file = req.file;
    let campaignId: number;
    try {
      campaignId = await resolveActiveCampaignId(db, req.body?.campaignId);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'No active campaign configured.' });
      return;
    }
    const requestedDatasetType = req.body?.datasetType ? (String(req.body.datasetType) as DatasetType) : undefined;

    if (!file) {
      res.status(400).json({ detail: 'Please attach an Excel (.xlsx, .xls) or CSV (.csv) file.' });
      return;
    }

    const ext = file.originalname.toLowerCase().split('.').pop() || '';
    if (!['xlsx', 'xls', 'csv'].includes(ext)) {
      res.status(400).json({ detail: 'Unsupported file extension. Upload .xlsx, .xls, or .csv files only.' });
      return;
    }

    const magicCheck = validateUploadMagicBytes(file.buffer, ext);
    if (!magicCheck.ok) {
      res.status(400).json({ detail: magicCheck.error || 'Invalid file signature.' });
      return;
    }

    try {
      const checksum = sha256Hex(file.buffer);
      const created = await createInitialSyncJob(db, {
        campaignId,
        datasetType: requestedDatasetType,
        fileName: file.originalname,
        fileExt: ext as 'xlsx' | 'xls' | 'csv',
        fileBuffer: file.buffer,
        checksum,
        userId: actor.id,
      });

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'EXCEL_SYNC_FILE_UPLOADED',
        entityType: 'excel_sync_jobs',
        entityId: created.jobId,
        afterState: {
          fileName: file.originalname,
          fileExt: ext,
          campaignId,
          detectedDatasetType: created.detectedDatasetType,
          totalRows: created.parsed.totalRows,
        },
        req,
      });

      res.status(201).json({
        jobId: created.jobId,
        syncStatus: 'PENDING_VALIDATION',
        fileName: file.originalname,
        fileExt: ext,
        campaign: created.campaign,
        detectedDatasetType: created.detectedDatasetType,
        totalRows: created.parsed.totalRows,
        sheets: created.parsed.sheets.map((s) => ({
          worksheet: s.worksheet,
          isSummarySheet: s.isSummarySheet,
          detectedDayNumber: s.detectedDayNumber,
          headerRowNumber: s.headerRowNumber,
          dataStartRowNumber: s.dataStartRowNumber,
          dataRowCount: s.dataRowCount,
          isOhbPositionalLayout: s.isOhbPositionalLayout,
          columns: s.columns,
          sampleRows: s.rows.slice(0, 8).map((r) => ({ rowNumber: r.rowNumber, ...r.cells })),
        })),
        allColumns: created.parsed.allColumns,
        suggestedMapping: created.suggestedMapping,
        matchedHeaders: created.matchedHeaders,
        unrecognizedColumns: created.unrecognizedColumns,
        missingRequiredFields: created.missingRequiredFields,
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.' });
    }
  }));

  router.post('/jobs/:id/validate', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const jobId = Number(req.params.id);
    const {
      campaignId,
      datasetType,
      selectedWorksheets,
      mapping,
      conflictMode,
      targetReportStatus,
    } = req.body ?? {};

    try {
      const result = await validateSyncJob(db, {
        jobId,
        campaignId: campaignId ? Number(campaignId) : undefined,
        datasetType: datasetType ? (String(datasetType) as DatasetType) : undefined,
        selectedWorksheets: Array.isArray(selectedWorksheets) ? selectedWorksheets.map(String) : undefined,
        mapping: mapping && typeof mapping === 'object' ? (mapping as Record<string, string>) : undefined,
        conflictMode: conflictMode as ConflictMode | undefined,
        targetReportStatus: targetReportStatus as TargetReportStatus | undefined,
      });

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'EXCEL_SYNC_VALIDATED',
        entityType: 'excel_sync_jobs',
        entityId: jobId,
        afterState: {
          syncStatus: result.syncStatus,
          datasetType: result.datasetType,
          counts: result.counts,
        },
        req,
      });

      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Validation failed.' });
    }
  }));

  router.post('/jobs/:id/confirm', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const jobId = Number(req.params.id);
    const { allowPartialWithErrors, conflictMode, targetReportStatus } = req.body ?? {};

    try {
      const outcome = await confirmExcelSyncJob(db, {
        jobId,
        actorId: actor.id,
        actorUsername: actor.username,
        allowPartialWithErrors: Boolean(allowPartialWithErrors),
        conflictMode: conflictMode as ConflictMode | undefined,
        targetReportStatus: targetReportStatus as TargetReportStatus | undefined,
      });

      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'EXCEL_SYNC_CONFIRMED',
        entityType: 'excel_sync_jobs',
        entityId: jobId,
        afterState: outcome,
        req,
      });

      res.json({ ok: true, ...outcome });
    } catch (err) {
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'EXCEL_SYNC_FAILED',
        entityType: 'excel_sync_jobs',
        entityId: jobId,
        afterState: { error: err instanceof Error ? err.message : 'Sync failed' },
        req,
      }).catch(() => undefined);

      res.status(409).json({ detail: err instanceof Error ? err.message : 'Synchronization failed.' });
    }
  }));

  router.post('/jobs/:id/rollback', asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const jobId = Number(req.params.id);
    try {
      const outcome = await rollbackExcelSyncJob(db, { jobId, actorId: actor.id });
      await recordAuditLog(db, {
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'EXCEL_SYNC_ROLLED_BACK',
        entityType: 'excel_sync_jobs',
        entityId: jobId,
        afterState: outcome,
        req,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(409).json({ detail: err instanceof Error ? err.message : 'Rollback failed.' });
    }
  }));

  router.get('/jobs/:id/download/:kind', asyncHandler(async (req: Request, res: Response) => {
    const jobId = Number(req.params.id);
    const kind = String(req.params.kind || '').toLowerCase();
    const job = await db.queryOne<Record<string, unknown>>(
      `SELECT j.*, u1.full_name AS uploaded_by_name, u2.full_name AS confirmed_by_name
       FROM excel_sync_jobs j
       LEFT JOIN users u1 ON u1.id = j.uploaded_by
       LEFT JOIN users u2 ON u2.id = j.confirmed_by
       WHERE j.id = $1`,
      [jobId]
    );
    if (!job) {
      res.status(404).json({ detail: 'Sync job not found.' });
      return;
    }

    if (kind === 'summary') {
      const payload = {
        jobId: job.id,
        fileName: job.file_name,
        datasetType: job.dataset_type,
        campaignYear: job.campaign_year,
        roundNumber: job.round_number,
        syncStatus: job.sync_status,
        conflictMode: job.conflict_mode,
        targetReportStatus: job.target_report_status,
        counts: {
          totalRows: job.total_rows,
          validRows: job.valid_rows,
          invalidRows: job.invalid_rows,
          duplicateRows: job.duplicate_rows,
          ambiguousRows: job.ambiguous_rows,
          insertedRows: job.inserted_rows,
          updatedRows: job.updated_rows,
          skippedRows: job.skipped_rows,
          failedRows: job.failed_rows,
        },
        preImportBackupFile: job.pre_import_backup_file,
        uploadedBy: job.uploaded_by_name,
        confirmedBy: job.confirmed_by_name,
        createdAt: job.created_at,
        completedAt: job.completed_at,
        rolledBackAt: job.rolled_back_at,
        validationSummary: JSON.parse(String(job.validation_summary_json || '{}')),
      };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="excel_sync_summary_${jobId}.json"`);
      res.send(JSON.stringify(payload, null, 2));
      return;
    }

    if (kind === 'errors') {
      const errors = JSON.parse(String(job.validation_errors_json || '[]')) as ValidationIssue[];
      const csv = buildValidationErrorsCsv(errors);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="excel_sync_errors_${jobId}.csv"`);
      res.send(csv);
      return;
    }

    if (kind === 'failed') {
      const failed = JSON.parse(String(job.failed_records_json || '[]')) as Array<{
        worksheet: string;
        rowNumber: number;
        errors: string[];
        raw: Record<string, string>;
      }>;
      const csv = buildFailedRecordsCsv(failed);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="excel_sync_failed_records_${jobId}.csv"`);
      res.send(csv);
      return;
    }

    if (kind === 'original') {
      try {
        const fullPath = resolveSafeSyncFilePath(String(job.stored_file_path));
        if (!fs.existsSync(fullPath)) {
          res.status(404).json({ detail: 'Original uploaded file is no longer available on disk.' });
          return;
        }
        const dlName = String(job.file_name).replace(/["\r\n]/g, '_');
        res.setHeader('Content-Disposition', `attachment; filename="${dlName}"`);
        res.sendFile(fullPath);
      } catch {
        res.status(400).json({ detail: 'Invalid stored file path.' });
      }
      return;
    }

    res.status(400).json({ detail: 'Unsupported download kind. Use summary, errors, failed, or original.' });
  }));

  return router;
}
