import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  createRequireAdminMiddleware,
  createRequireSyncedDatabaseUser,
  UserSyncError,
  type AuthenticatedRequest,
} from '../../src/server/authorization/requireAdmin.ts';
import type { AppServerConfig } from '../../src/server/config/env.ts';
import {
  generatePlaintextApiKey,
  ingestExternalAiPayload,
  reviewAiIngestionItem,
  type AiIngestionServiceDeps,
} from '../../src/server/services/aiIngestionService.ts';
import {
  recordBackupExecution,
  recordBackupRestoreDrill,
  type BackupServiceDeps,
} from '../../src/server/services/backupService.ts';
import { processSourceImport } from '../../src/server/services/importService.ts';
import type { IStorageService } from '../../src/server/storage/StorageService.ts';
import type {
  AiIngestionQueueItem,
  BackupAlert,
  BackupRestoreTest,
  BackupRun,
  SourceRecord,
} from '../../src/types/archive.ts';

/**
 * Testes de integração de middlewares e fluxos de serviço em memória.
 * IMPORTANTE: Estes testes não utilizam nem comprovam conexão real com Neon PostgreSQL,
 * Firebase Authentication ou Google Cloud Storage em ambiente externo.
 */

const VALID_OWNER_DB_UUID = '11111111-1111-4111-8111-111111111111';

function makeTestConfig(overrides: Partial<AppServerConfig> = {}): AppServerConfig {
  return {
    port: 3000,
    nodeEnv: 'production',
    isProduction: true,
    appUrl: 'http://localhost:3000',
    databaseUrl: null,
    sqlHost: null,
    sqlUser: null,
    sqlPassword: null,
    sqlDbName: null,
    cloudSqlSocketConfigured: false,
    firestoreDatabaseId: null,
    firebaseProjectId: 'test-project',
    firebaseClientVars: { apiKey: true, authDomain: true, projectId: true, appId: true },
    firebaseClientConfigured: true,
    adminFirebaseUid: 'owner-firebase-uid-1',
    adminEmail: 'fteraoka@gmail.com',
    devAuthBypass: false,
    storageDriver: 'gcs',
    gcsBucketName: 'primary-archive-bucket',
    googleCredentialsConfigured: false,
    maxUploadSizeMb: 50,
    geminiApiKeyConfigured: false,
    backupEnabled: true,
    backupDestinationConfigured: true,
    backupRetentionDays: 30,
    backupVersioningEnabled: true,
    backupMaxAgeHours: 24,
    backupRunnerToken: 'secret-backup-runner-token-123456',
    backupRunnerTokenConfigured: true,
    ...overrides,
  };
}

function makeMockRes() {
  const res: Partial<Response> & { statusCode: number; body: unknown } = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this as Response;
    },
    json(payload: unknown) {
      this.body = payload;
      return this as Response;
    },
  };
  return res;
}

// ============================================================================
// 1. Integração Auth Middleware + Sincronização UUID no PostgreSQL
// ============================================================================

test('[Integração] Auth Middleware: valida ID Token Google e vincula UUID real do PostgreSQL', async () => {
  const cfg = makeTestConfig();
  const middleware = createRequireAdminMiddleware({
    getConfig: () => cfg,
    isServerConfigured: () => true,
    verifyToken: async () =>
      ({
        uid: 'owner-firebase-uid-1',
        email: 'fteraoka@gmail.com',
        email_verified: true,
        name: 'Fábio Teraoka',
        firebase: { sign_in_provider: 'google.com', identities: {} },
      }) as unknown as DecodedIdToken,
    syncUser: async () => VALID_OWNER_DB_UUID,
  });

  const req = { headers: { authorization: 'Bearer valid-token' } } as AuthenticatedRequest;
  const res = makeMockRes();
  let nextCalled = false;

  await middleware(req as Request, res as Response, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.verifiedByIdToken, true);
  assert.equal(req.isDevBypass, false);
  assert.equal(req.authUser?.id, VALID_OWNER_DB_UUID);
  assert.equal(req.authUser?.firebaseUid, 'owner-firebase-uid-1');
  assert.equal(req.userSyncError, undefined);
});

test('[Integração] Auth Middleware + DB Guard: nunca usa Firebase UID como UUID e bloqueia operação se sincronização falhar', async () => {
  const cfg = makeTestConfig({ adminFirebaseUid: 'owner-firebase-uid-1' });
  const decodedMock = {
    uid: 'owner-firebase-uid-1',
    email: 'fteraoka@gmail.com',
    email_verified: true,
    name: 'Fábio Teraoka',
    firebase: { sign_in_provider: 'google.com', identities: {} },
  } as unknown as DecodedIdToken;

  // Cenário A: syncUser falha ao consultar PostgreSQL
  const authOnSyncFailure = createRequireAdminMiddleware({
    getConfig: () => cfg,
    isServerConfigured: () => true,
    verifyToken: async () => decodedMock,
    syncUser: async () => {
      throw new UserSyncError('Falha ao sincronizar usuário no PostgreSQL.');
    },
  });

  const dbGuard = createRequireSyncedDatabaseUser(() => true);

  const reqA = { headers: { authorization: 'Bearer valid-token' } } as AuthenticatedRequest;
  const resA = makeMockRes();
  let authNextA = false;
  await authOnSyncFailure(reqA as Request, resA as Response, () => {
    authNextA = true;
  });

  assert.equal(authNextA, true);
  assert.equal(reqA.authUser?.id, null);
  assert.notEqual(reqA.authUser?.id, 'owner-firebase-uid-1');
  assert.ok(reqA.userSyncError);

  let dbNextA = false;
  dbGuard(reqA, resA as Response, () => {
    dbNextA = true;
  });
  assert.equal(dbNextA, false);
  assert.equal(resA.statusCode, 503);
  assert.equal((resA.body as { error: string }).error, 'USER_SYNC_FAILED');

  // Cenário B: mesmo se syncUser retornasse indevidamente um Firebase UID em vez de UUID, é rejeitado
  const authReturningUid = createRequireAdminMiddleware({
    getConfig: () => cfg,
    isServerConfigured: () => true,
    verifyToken: async () => decodedMock,
    syncUser: async () => 'owner-firebase-uid-1',
  });

  const reqB = { headers: { authorization: 'Bearer valid-token' } } as AuthenticatedRequest;
  const resB = makeMockRes();
  await authReturningUid(reqB as Request, resB as Response, () => {});
  assert.equal(reqB.authUser?.id, null);

  let dbNextB = false;
  dbGuard(reqB, resB as Response, () => {
    dbNextB = true;
  });
  assert.equal(dbNextB, false);
  assert.equal(resB.statusCode, 503);
  assert.equal((resB.body as { error: string }).error, 'USER_SYNC_FAILED');
});

test('[Integração] Auth Middleware: rejeita token expirado/inválido (401) e header ausente (401)', async () => {
  const cfg = makeTestConfig();
  const middleware = createRequireAdminMiddleware({
    getConfig: () => cfg,
    isServerConfigured: () => true,
    verifyToken: async () => {
      throw new Error('Firebase ID token has expired');
    },
  });

  const noHeaderReq = { headers: {} } as AuthenticatedRequest;
  const noHeaderRes = makeMockRes();
  await middleware(noHeaderReq as Request, noHeaderRes as Response, () => {});
  assert.equal(noHeaderRes.statusCode, 401);

  const badTokenReq = { headers: { authorization: 'Bearer expired' } } as AuthenticatedRequest;
  const badTokenRes = makeMockRes();
  await middleware(badTokenReq as Request, badTokenRes as Response, () => {});
  assert.equal(badTokenRes.statusCode, 401);
});

test('[Integração] Auth Middleware: DEV_AUTH_BYPASS não cria usuário fictício nem marca autenticação real', async () => {
  const cfg = makeTestConfig({ nodeEnv: 'development', isProduction: false, devAuthBypass: true });
  const middleware = createRequireAdminMiddleware({
    getConfig: () => cfg,
  });

  const req = { headers: {} } as AuthenticatedRequest;
  const res = makeMockRes();
  let nextCalled = false;

  await middleware(req as Request, res as Response, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.isDevBypass, true);
  assert.equal(req.verifiedByIdToken, false);
  assert.equal(req.authUser, undefined);
});

// ============================================================================
// 2. Fluxo de API de entrada para outras IAs (chaves, escopos, quarentena)
// ============================================================================

test('[Integração] AI Ingestion API: rejeita chave revogada, escopo insuficiente e origem incompatível', async () => {
  const { rawKey, keyHash, prefix } = generatePlaintextApiKey();

  const revokedResult = await ingestExternalAiPayload(
    {
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        source_app: 'chatgpt',
        external_id: 'conv-1',
        target_kind: 'conversation',
        title: 'Teste',
        messages: [{ role: 'user', content: 'Olá' }],
      },
    },
    {
      findKeyByHash: async () => ({
        id: 'key-1',
        name: 'ChatGPT Sync',
        source_app: 'chatgpt',
        key_prefix: prefix,
        key_hash: keyHash,
        scopes: ['ingest:conversation'],
        last_used_at: null,
        expires_at: null,
        revoked_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      }),
    }
  );
  assert.equal(revokedResult.ok, false);
  if (!revokedResult.ok) assert.equal(revokedResult.error, 'API_KEY_REVOKED');

  const scopeDenied = await ingestExternalAiPayload(
    {
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        source_app: 'chatgpt',
        external_id: 'note-1',
        target_kind: 'knowledge_note',
        title: 'Nota',
        content: 'Conteúdo recebido',
      },
    },
    {
      findKeyByHash: async () => ({
        id: 'key-1',
        name: 'ChatGPT Sync',
        source_app: 'chatgpt',
        key_prefix: prefix,
        key_hash: keyHash,
        scopes: ['ingest:conversation'],
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
        created_at: new Date().toISOString(),
      }),
    }
  );
  assert.equal(scopeDenied.ok, false);
  if (!scopeDenied.ok) assert.equal(scopeDenied.error, 'INSUFFICIENT_SCOPE');

  const sourceMismatch = await ingestExternalAiPayload(
    {
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        source_app: 'grok',
        external_id: 'conv-grok-1',
        target_kind: 'conversation',
        title: 'Grok',
        messages: [{ role: 'user', content: 'Oi' }],
      },
    },
    {
      findKeyByHash: async () => ({
        id: 'key-1',
        name: 'ChatGPT Sync',
        source_app: 'chatgpt',
        key_prefix: prefix,
        key_hash: keyHash,
        scopes: ['ingest:conversation'],
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
        created_at: new Date().toISOString(),
      }),
    }
  );
  assert.equal(sourceMismatch.ok, false);
  if (!sourceMismatch.ok) assert.equal(sourceMismatch.error, 'SOURCE_APP_MISMATCH');
});

test('[Integração] AI Ingestion API: enfileira em quarentena ai_generated, evita duplicidade e exige aprovação', async () => {
  const { rawKey, keyHash, prefix } = generatePlaintextApiKey();
  const queueStore: AiIngestionQueueItem[] = [];
  const auditActions: string[] = [];
  let createdConfirmedFact: string | null | undefined = 'UNSET';

  const deps: AiIngestionServiceDeps = {
    findKeyByHash: async () => ({
      id: 'key-1',
      name: 'Gemini Connector',
      source_app: 'gemini',
      key_prefix: prefix,
      key_hash: keyHash,
      scopes: ['ingest:knowledge'],
      last_used_at: null,
      expires_at: null,
      revoked_at: null,
      created_at: new Date().toISOString(),
    }),
    touchKeyLastUsed: async () => {},
    findDuplicate: async ({ source_app, external_id, idempotency_key }) =>
      queueStore.find(
        (i) =>
          (i.source_app === source_app && i.external_id === external_id) ||
          (idempotency_key && i.idempotency_key === idempotency_key)
      ) ?? null,
    createQueueRecord: async (input) => {
      const created: AiIngestionQueueItem = {
        id: 'queue-uuid-1',
        integration_key_id: input.integration_key_id,
        source_app: input.source_app,
        external_id: input.external_id,
        idempotency_key: input.idempotency_key ?? null,
        target_kind: input.target_kind,
        title: input.title,
        raw_content: input.raw_content,
        payload_sha256: input.payload_sha256,
        captured_at: input.captured_at,
        review_status: 'pending_review',
        origin_type: 'ai_generated',
        promoted_resource_type: null,
        promoted_resource_id: null,
        reviewed_at: null,
        review_notes: null,
        created_at: new Date().toISOString(),
      };
      queueStore.push(created);
      return created;
    },
    getQueueRecord: async (id: string) => queueStore.find((i) => i.id === id) ?? null,
    markReviewed: async (id, patch) => {
      const item = queueStore.find((i) => i.id === id)!;
      item.review_status = patch.review_status;
      item.promoted_resource_type = patch.promoted_resource_type ?? null;
      item.promoted_resource_id = patch.promoted_resource_id ?? null;
      return item;
    },
    createKnowledgeNote: async (_uid, data) => {
      createdConfirmedFact = data.confirmed_fact;
      assert.equal(data.origin_type, 'ai_generated');
      assert.equal(data.confirmed_fact, null);
      return { id: 'kn-uuid-1' } as never;
    },
    recordAuditLog: async (entry) => {
      auditActions.push(entry.action);
    },
  };

  const first = await ingestExternalAiPayload(
    {
      authHeader: `Bearer ${rawKey}`,
      idempotencyKey: 'idem-abc-1',
      rawBody: {
        source_app: 'gemini',
        external_id: 'gem-ext-100',
        target_kind: 'knowledge_note',
        title: 'Resumo de reunião',
        content: 'Conteúdo sugerido pela IA.',
      },
    },
    deps
  );
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.duplicate, false);
    assert.equal(first.item.review_status, 'pending_review');
    assert.equal(first.item.origin_type, 'ai_generated');
  }

  const second = await ingestExternalAiPayload(
    {
      authHeader: `Bearer ${rawKey}`,
      idempotencyKey: 'idem-abc-1',
      rawBody: {
        source_app: 'gemini',
        external_id: 'gem-ext-100',
        target_kind: 'knowledge_note',
        title: 'Resumo de reunião',
        content: 'Conteúdo sugerido pela IA.',
      },
    },
    deps
  );
  assert.equal(second.ok, true);
  if (second.ok) assert.equal(second.duplicate, true);
  assert.equal(queueStore.length, 1);

  const approved = await reviewAiIngestionItem(
    {
      id: 'queue-uuid-1',
      decision: 'approve',
      actorUserId: VALID_OWNER_DB_UUID,
      actorEmail: 'fteraoka@gmail.com',
    },
    deps
  );
  assert.equal(approved.ok, true);
  assert.equal(createdConfirmedFact, null);
  assert.deepEqual(auditActions, [
    'ai_ingestion.received',
    'ai_ingestion.duplicate_skipped',
    'ai_ingestion.approved',
  ]);
});

// ============================================================================
// 3. Fluxo de Backup (integridade, destino independente, alertas e restauração)
// ============================================================================

test('[Integração] Backup: bloqueia destino igual ao bucket primário, exige manifest SHA-256 e alerta falhas', async () => {
  const cfg = makeTestConfig();
  const alerts: BackupAlert[] = [];
  const runs: BackupRun[] = [];
  const tests: BackupRestoreTest[] = [];

  const deps: BackupServiceDeps = {
    getConfig: () => cfg,
    createBackupRun: async (input) => {
      const r: BackupRun = {
        id: `run-${runs.length + 1}`,
        backup_scope: input.backup_scope,
        trigger_type: input.trigger_type,
        status: input.status,
        destination_uri: input.destination_uri,
        retention_days: input.retention_days,
        versioning_enabled: input.versioning_enabled,
        manifest_sha256: input.manifest_sha256 ?? null,
        size_bytes: input.size_bytes ?? null,
        records_count: input.records_count ?? null,
        error_message: input.error_message ?? null,
        started_at: new Date().toISOString(),
        completed_at: input.completed_at ?? null,
        verified_at: input.verified_at ?? null,
        created_at: new Date().toISOString(),
      };
      runs.push(r);
      return r;
    },
    createRestoreTest: async (input) => {
      const t: BackupRestoreTest = {
        id: `rt-${tests.length + 1}`,
        backup_run_id: input.backup_run_id ?? null,
        isolated_environment: input.isolated_environment,
        status: input.status,
        integrity_verified: input.integrity_verified,
        duration_ms: input.duration_ms ?? null,
        notes: input.notes ?? null,
        tested_at: new Date().toISOString(),
      };
      tests.push(t);
      return t;
    },
    createAlert: async (input) => {
      const a: BackupAlert = {
        id: `alert-${alerts.length + 1}`,
        severity: input.severity,
        alert_type: input.alert_type,
        message: input.message,
        backup_run_id: input.backup_run_id ?? null,
        resolved_at: null,
        created_at: new Date().toISOString(),
      };
      alerts.push(a);
      return a;
    },
    recordAuditLog: async () => {},
  };

  const sameDest = await recordBackupExecution(
    {
      backup_scope: 'full',
      trigger_type: 'external_runner',
      status: 'completed',
      destination_uri: 'gs://primary-archive-bucket/backups',
      manifest_sha256: 'a'.repeat(64),
    },
    { userId: null, email: 'backup-runner@system' },
    deps
  );
  assert.equal(sameDest.ok, false);
  assert.equal(sameDest.error, 'INDEPENDENT_DESTINATION_REQUIRED');

  const noHash = await recordBackupExecution(
    {
      backup_scope: 'postgresql',
      trigger_type: 'external_runner',
      status: 'completed',
      destination_uri: 'gs://independent-archive-dr-bucket/pg',
      manifest_sha256: null,
    },
    { userId: null, email: 'backup-runner@system' },
    deps
  );
  assert.equal(noHash.ok, false);
  assert.equal(noHash.error, 'INTEGRITY_HASH_REQUIRED');
  assert.equal(alerts.at(-1)?.alert_type, 'integrity_mismatch');

  const validRun = await recordBackupExecution(
    {
      backup_scope: 'full',
      trigger_type: 'scheduled',
      status: 'verified',
      destination_uri: 'gs://independent-archive-dr-bucket/full',
      manifest_sha256: 'b'.repeat(64),
      size_bytes: 2048,
    },
    { userId: null, email: 'backup-runner@system' },
    deps
  );
  assert.equal(validRun.ok, true);
  assert.equal(validRun.alertCreated, null);

  const failedDrill = await recordBackupRestoreDrill(
    {
      backup_run_id: validRun.run!.id,
      isolated_environment: 'sandbox-pg-restore',
      status: 'failed',
      integrity_verified: false,
    },
    { userId: VALID_OWNER_DB_UUID, email: 'fteraoka@gmail.com' },
    deps
  );
  assert.equal(failedDrill.alertCreated?.alert_type, 'restore_test_failed');
});

// ============================================================================
// 4. Pipeline de integridade dos arquivos em 5 etapas
// ============================================================================

test('[Integração] Pipeline de arquivos: impede concluir sem preservação no GCS e permite retry', async () => {
  const sourcesStore: SourceRecord[] = [];
  let documentsCreated = 0;

  const makeMockFile = (text: string): Express.Multer.File =>
    ({
      originalname: 'nota.txt',
      mimetype: 'text/plain',
      size: Buffer.byteLength(text),
      buffer: Buffer.from(text, 'utf8'),
    }) as Express.Multer.File;

  const unconfiguredStorage: IStorageService = {
    getStatus: () => ({
      driver: 'gcs',
      configured: false,
      bucketNameConfigured: false,
      maxUploadSizeMb: 50,
    }),
    testConnection: async () => ({
      tested: false,
      ok: false,
      writeOk: false,
      readOk: false,
      integrityOk: false,
      cleanupOk: false,
    }),
    computeSha256: (buf) => crypto.createHash('sha256').update(buf).digest('hex'),
    storeOriginalFile: async ({ buffer }) => ({
      stored: false,
      provider: 'unconfigured',
      objectKey: null,
      sha256Hash: crypto.createHash('sha256').update(buffer).digest('hex'),
      sizeBytes: buffer.byteLength,
      message: 'GCS não configurado.',
    }),
    storeProcessedArtifact: async () => ({ stored: false, objectKey: null }),
    verifyBackupStorageReady: async () => ({
      ready: false,
      provider: 'unconfigured',
      bucketName: null,
      blockerCode: 'GCS_NOT_CONFIGURED',
      message: 'GCS não configurado.',
    }),
    createResumableUploadSession: async () => {
      throw new Error('GCS_NOT_CONFIGURED');
    },
    uploadResumableChunk: async () => {
      throw new Error('GCS_NOT_CONFIGURED');
    },
    queryResumableUploadOffset: async () => ({ completed: false, committedBytes: 0 }),
    verifyPersistedObject: async ({ objectKey }) => ({
      persisted: false,
      objectKey,
      sizeBytes: 0,
      contentType: null,
      etag: null,
      crc32c: null,
      md5Hash: null,
      verifiedAt: new Date().toISOString(),
    }),
    readObjectRange: async () => new Uint8Array(0),
    storeAttachmentObject: async ({ objectKey }) => ({ stored: false, objectKey, sizeBytes: 0 }),
    openAttachmentWriteStream: () => ({
      write: async () => {
        throw new Error('GCS_NOT_CONFIGURED');
      },
      abort: async () => undefined,
      finalize: async () => {
        throw new Error('GCS_NOT_CONFIGURED');
      },
    }),
    openObjectReadStream: async () => {
      throw new Error('GCS_NOT_CONFIGURED');
    },
  };

  const workingStorage: IStorageService = {
    ...unconfiguredStorage,
    getStatus: () => ({
      driver: 'gcs',
      configured: true,
      bucketNameConfigured: true,
      maxUploadSizeMb: 50,
    }),
    storeOriginalFile: async ({ buffer, originalFilename }) => ({
      stored: true,
      provider: 'gcs',
      objectKey: `originals/2026/11/txt/abc_${originalFilename}`,
      sha256Hash: crypto.createHash('sha256').update(buffer).digest('hex'),
      sizeBytes: buffer.byteLength,
    }),
  };

  const repoDeps = {
    findSourceBySha256: async (sha: string) =>
      sourcesStore.find((s) => s.sha256_hash === sha) ?? null,
    createSource: async (_uid: string | null, input: Record<string, unknown>) => {
      const rec = {
        id: `src-${sourcesStore.length + 1}`,
        ...(input as Partial<SourceRecord>),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as SourceRecord;
      sourcesStore.push(rec);
      return rec;
    },
    updateSourcePipeline: async (id: string, patch: Record<string, unknown>) => {
      const target = sourcesStore.find((s) => s.id === id)!;
      Object.assign(target, patch);
      return target;
    },
    createDocument: async () => {
      documentsCreated += 1;
      return { id: `doc-${documentsCreated}` } as never;
    },
    recordAuditLog: async () => {},
  };

  const blocked = await processSourceImport(
    {
      ownerUserId: VALID_OWNER_DB_UUID,
      actorEmail: 'fteraoka@gmail.com',
      sourceKind: 'txt',
      title: 'Nota importante',
      file: makeMockFile('Conteúdo preservado apenas se GCS confirmar.'),
    },
    { ...repoDeps, storage: unconfiguredStorage }
  );

  assert.equal(blocked.completed, false);
  assert.equal(blocked.source.import_status, 'storage_failed');
  assert.equal(blocked.source.pipeline_stage, 'storage_failed');
  assert.equal(documentsCreated, 0);

  const retried = await processSourceImport(
    {
      ownerUserId: VALID_OWNER_DB_UUID,
      actorEmail: 'fteraoka@gmail.com',
      sourceKind: 'txt',
      title: 'Nota importante',
      file: makeMockFile('Conteúdo preservado apenas se GCS confirmar.'),
    },
    { ...repoDeps, storage: workingStorage }
  );

  assert.equal(retried.completed, true);
  assert.equal(retried.duplicate, false);
  assert.equal(retried.source.import_status, 'processed');
  assert.equal(retried.source.pipeline_stage, 'extracted_indexed');
  assert.ok(retried.source.file_received_at);
  assert.ok(retried.source.file_validated_at);
  assert.ok(retried.source.db_registered_at);
  assert.ok(retried.source.gcs_stored_at);
  assert.ok(retried.source.content_indexed_at);
  assert.equal(documentsCreated, 1);

  const duplicate = await processSourceImport(
    {
      ownerUserId: VALID_OWNER_DB_UUID,
      actorEmail: 'fteraoka@gmail.com',
      sourceKind: 'txt',
      title: 'Nota importante',
      file: makeMockFile('Conteúdo preservado apenas se GCS confirmar.'),
    },
    { ...repoDeps, storage: workingStorage }
  );

  assert.equal(duplicate.completed, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(documentsCreated, 1);
});
