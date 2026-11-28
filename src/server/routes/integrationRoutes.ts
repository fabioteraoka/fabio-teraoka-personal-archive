import { Router, type Request } from 'express';
import { getServerConfig } from '../config/env.ts';
import { isDatabaseConfigured } from '../database/pool.ts';
import { ingestExternalAiPayload } from '../services/aiIngestionService.ts';
import {
  BackupRestoreTestInputSchema,
  BackupRunInputSchema,
  recordBackupExecution,
  recordBackupRestoreDrill,
  verifyBackupRunnerToken,
} from '../services/backupService.ts';
import {
  buildAiIntegrationOpenApiSpec,
  firestoreAiBridge,
} from '../services/firestoreAiBridgeService.ts';

export const integrationRoutes = Router();

function isFirestoreModeActive(): boolean {
  return !isDatabaseConfigured() && Boolean(getServerConfig().firestoreDatabaseId);
}

function resolveRequestBaseUrl(req: Request): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0]?.trim() || req.protocol
      : req.protocol;
  const hostHeader = req.headers['x-forwarded-host'] ?? req.get('host');
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0]?.trim() : '';
  if (host) {
    return `${proto || 'https'}://${host}`;
  }
  return getServerConfig().appUrl;
}

// Especificação OpenAPI 3.1 para conectar ChatGPT Custom GPT Actions e outras IAs
integrationRoutes.get('/ai/openapi.json', (req, res) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(buildAiIntegrationOpenApiSpec(resolveRequestBaseUrl(req)));
});

// Consulta de contexto autorizado (categorias, projetos e permissões da credencial)
integrationRoutes.get('/ai/context', (req, res) => {
  if (!isFirestoreModeActive()) {
    res.status(501).json({
      error: 'NOT_AVAILABLE_IN_PG_MODE',
      message: 'Consulta de contexto disponível no modo Cloud Firestore.',
    });
    return;
  }

  const result = firestoreAiBridge.getAuthorizedContext(req.headers.authorization);
  if (!result.ok) {
    res.status(result.statusCode).json({ error: result.error, message: result.message });
    return;
  }

  res.json(result.context);
});

// Consulta de registros autorizados (exclui registros marcados como restricted)
integrationRoutes.get('/ai/records', (req, res) => {
  if (!isFirestoreModeActive()) {
    res.status(501).json({
      error: 'NOT_AVAILABLE_IN_PG_MODE',
      message: 'Consulta de registros disponível no modo Cloud Firestore.',
    });
    return;
  }

  const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 30;
  const result = firestoreAiBridge.queryAuthorizedRecords(req.headers.authorization, {
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
    record_type: typeof req.query.record_type === 'string' ? req.query.record_type : undefined,
    category_id: typeof req.query.category_id === 'string' ? req.query.category_id : undefined,
    category_code: typeof req.query.category_code === 'string' ? req.query.category_code : undefined,
    category_name: typeof req.query.category_name === 'string' ? req.query.category_name : undefined,
    project_id: typeof req.query.project_id === 'string' ? req.query.project_id : undefined,
    project_title: typeof req.query.project_title === 'string' ? req.query.project_title : undefined,
    external_id: typeof req.query.external_id === 'string' ? req.query.external_id : undefined,
    limit: Number.isFinite(limitRaw) ? limitRaw : 30,
  });

  if (!result.ok) {
    res.status(result.statusCode).json({ error: result.error, message: result.message });
    return;
  }

  res.json({
    total: result.total,
    items: result.items,
  });
});

// Atualização explícita de registro existente por external_id
integrationRoutes.put('/ai/records/:externalId', (req, res) => {
  if (!isFirestoreModeActive()) {
    res.status(501).json({
      error: 'NOT_AVAILABLE_IN_PG_MODE',
      message: 'Atualização direta disponível no modo Cloud Firestore.',
    });
    return;
  }

  const idempotencyHeader =
    typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;

  const result = firestoreAiBridge.updateByExternalId({
    authHeader: req.headers.authorization,
    externalId: req.params.externalId,
    idempotencyKey: idempotencyHeader,
    rawBody: req.body,
  });

  if (!result.ok) {
    res.status(result.statusCode).json({ error: result.error, message: result.message });
    return;
  }

  res.status(result.statusCode).json({
    accepted: true,
    duplicate: result.duplicate,
    updated: result.updated,
    review_status: result.item.review_status,
    origin_type: result.item.origin_type,
    item_id: result.item.id,
    source_app: result.item.source_app,
    external_id: result.item.external_id,
    target_kind: result.item.target_kind,
    category_id: result.item.category_id,
    category_name: result.item.category_name,
    project_id: result.item.project_id,
    project_title: result.item.project_title,
    payload_sha256: result.item.payload_sha256,
  });
});

integrationRoutes.patch('/ai/records/:externalId', (req, res) => {
  if (!isFirestoreModeActive()) {
    res.status(501).json({
      error: 'NOT_AVAILABLE_IN_PG_MODE',
      message: 'Atualização direta disponível no modo Cloud Firestore.',
    });
    return;
  }

  const idempotencyHeader =
    typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;

  const result = firestoreAiBridge.updateByExternalId({
    authHeader: req.headers.authorization,
    externalId: req.params.externalId,
    idempotencyKey: idempotencyHeader,
    rawBody: req.body,
  });

  if (!result.ok) {
    res.status(result.statusCode).json({ error: result.error, message: result.message });
    return;
  }

  res.status(result.statusCode).json({
    accepted: true,
    duplicate: result.duplicate,
    updated: result.updated,
    review_status: result.item.review_status,
    origin_type: result.item.origin_type,
    item_id: result.item.id,
    source_app: result.item.source_app,
    external_id: result.item.external_id,
    target_kind: result.item.target_kind,
    category_id: result.item.category_id,
    category_name: result.item.category_name,
    project_id: result.item.project_id,
    project_title: result.item.project_title,
    payload_sha256: result.item.payload_sha256,
  });
});

// Endpoint central de entrada para outras IAs (ChatGPT, Gemini, Grok, Claude, integrações externas)
integrationRoutes.post('/ai/ingest', async (req, res) => {
  const idempotencyHeader =
    typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key']
      : null;

  if (isFirestoreModeActive()) {
    try {
      const result = firestoreAiBridge.ingestOrUpdate({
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

      res.status(result.statusCode).json({
        accepted: true,
        duplicate: result.duplicate,
        updated: result.updated,
        auto_published: result.item.auto_publish,
        review_status: result.item.review_status,
        origin_type: result.item.origin_type,
        item_id: result.item.id,
        source_app: result.item.source_app,
        external_id: result.item.external_id,
        target_kind: result.item.target_kind,
        category_id: result.item.category_id,
        category_name: result.item.category_name,
        project_id: result.item.project_id,
        project_title: result.item.project_title,
        payload_sha256: result.item.payload_sha256,
      });
      return;
    } catch (err) {
      console.error('[AI Bridge Ingestion] Erro:', err instanceof Error ? err.message : err);
      res.status(500).json({
        error: 'INGESTION_ERROR',
        message: 'Erro interno ao processar entrada da integração.',
      });
      return;
    }
  }

  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'DATABASE_NOT_CONFIGURED',
      message: 'Banco de dados indisponível para registrar fila de ingestão.',
    });
    return;
  }

  try {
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
