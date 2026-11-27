import { Router } from 'express';
import { isDatabaseConfigured } from '../database/pool.ts';
import { ingestExternalAiPayload } from '../services/aiIngestionService.ts';
import {
  BackupRestoreTestInputSchema,
  BackupRunInputSchema,
  recordBackupExecution,
  recordBackupRestoreDrill,
  verifyBackupRunnerToken,
} from '../services/backupService.ts';

export const integrationRoutes = Router();

// Endpoint central de entrada para outras IAs (ChatGPT, Gemini, Grok, Claude, integrações externas)
// Autenticado por credencial individual revogável (Bearer ftia_*), sem acesso de leitura a dados privados.
integrationRoutes.post('/ai/ingest', async (req, res) => {
  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'DATABASE_NOT_CONFIGURED',
      message: 'Banco de dados indisponível para registrar fila de ingestão.',
    });
    return;
  }

  try {
    const idempotencyHeader =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : null;

    const result = await ingestExternalAiPayload({
      authHeader: req.headers.authorization,
      idempotencyKey: idempotencyHeader,
      rawBody: req.body,
    });

    if (!result.ok) {
      res.status(result.statusCode).json({
        error: result.error,
        message: result.message,
      });
      return;
    }

    res.status(result.duplicate ? 200 : 201).json({
      accepted: true,
      duplicate: result.duplicate,
      review_status: result.item.review_status,
      origin_type: result.item.origin_type,
      item_id: result.item.id,
      source_app: result.item.source_app,
      external_id: result.item.external_id,
      payload_sha256: result.item.payload_sha256,
    });
  } catch (err) {
    console.error('[AI Ingestion] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'INGESTION_ERROR',
      message: 'Erro interno ao processar entrada da integração.',
    });
  }
});

// Endpoint autenticado por BACKUP_RUNNER_TOKEN para rotinas externas reportarem backups e testes de restauração
integrationRoutes.post('/backup/report', async (req, res) => {
  if (!verifyBackupRunnerToken(req.headers.authorization)) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Token de executor de backup ausente ou inválido.',
    });
    return;
  }

  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'DATABASE_NOT_CONFIGURED',
      message: 'Banco de dados indisponível para registrar execução de backup.',
    });
    return;
  }

  const kind = req.body?.kind === 'restore_test' ? 'restore_test' : 'backup_run';

  try {
    if (kind === 'restore_test') {
      const parsed = BackupRestoreTestInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Dados de teste de restauração inválidos.',
        });
        return;
      }

      const result = await recordBackupRestoreDrill(parsed.data, {
        userId: null,
        email: 'backup-runner@system',
      });
      res.status(201).json(result);
      return;
    }

    const parsed = BackupRunInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Dados de execução de backup inválidos.',
      });
      return;
    }

    const result = await recordBackupExecution(parsed.data, {
      userId: null,
      email: 'backup-runner@system',
    });

    if (!result.ok) {
      res.status(422).json(result);
      return;
    }

    res.status(201).json(result);
  } catch (err) {
    console.error('[Backup Runner] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'BACKUP_REPORT_ERROR',
      message: 'Erro interno ao registrar relatório de backup.',
    });
  }
});
