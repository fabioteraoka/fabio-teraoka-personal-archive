import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AuthenticatedRequest } from '../../src/server/authorization/requireAdmin.ts';
import { createBackupImportRoutes } from '../../src/server/routes/backupImportRoutes.ts';
import { BackupImportService } from '../../src/server/services/backupImportService.ts';
import type {
  BackupStorageReadiness,
  IBackupStorageService,
  ResumableChunkResult,
  StorageStatus,
  VerifiedGcsObjectResult,
} from '../../src/server/storage/StorageService.ts';
import { sha256BytesSync } from '../../src/shared/backup/sha256Stream.ts';
import { buildSyntheticZip } from '../helpers/zipBuilder.ts';

class InMemoryBackupStorage implements IBackupStorageService {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType: string; metadata?: Record<string, string> }
  >();
  readonly uploads = new Map<
    string,
    { objectKey: string; contentType: string; expectedSizeBytes: number; buffer: Uint8Array; committedBytes: number }
  >();
  ready = true;
  blockerCode: BackupStorageReadiness['blockerCode'] = null;

  getStatus(): StorageStatus {
    return {
      driver: 'gcs',
      configured: this.ready,
      bucketNameConfigured: this.ready,
      maxUploadSizeMb: 2048,
    };
  }

  async verifyBackupStorageReady(): Promise<BackupStorageReadiness> {
    if (!this.ready) {
      return {
        ready: false,
        provider: 'unconfigured',
        bucketName: null,
        blockerCode: this.blockerCode ?? 'GCS_NOT_CONFIGURED',
        message: 'Google Cloud Storage privado não configurado.',
      };
    }
    return {
      ready: true,
      provider: 'gcs',
      bucketName: 'test-private-archive-bucket',
      blockerCode: null,
      message: null,
    };
  }

  async createResumableUploadSession(params: {
    objectKey: string;
    contentType: string;
    expectedSizeBytes: number;
  }): Promise<{ uploadUri: string; objectKey: string }> {
    const uploadUri = `memory://upload/${crypto.randomUUID()}`;
    this.uploads.set(uploadUri, {
      objectKey: params.objectKey,
      contentType: params.contentType,
      expectedSizeBytes: params.expectedSizeBytes,
      buffer: new Uint8Array(params.expectedSizeBytes),
      committedBytes: 0,
    });
    return { uploadUri, objectKey: params.objectKey };
  }

  async uploadResumableChunk(params: {
    uploadUri: string;
    startByte: number;
    endByteInclusive: number;
    totalBytes: number;
    chunk: Uint8Array;
  }): Promise<ResumableChunkResult> {
    const u = this.uploads.get(params.uploadUri);
    if (!u) throw new Error('Upload session missing');
    u.buffer.set(params.chunk, params.startByte);
    u.committedBytes = Math.max(u.committedBytes, params.endByteInclusive + 1);
    const completed = u.committedBytes >= params.totalBytes;
    if (completed) {
      this.objects.set(u.objectKey, {
        bytes: u.buffer.slice(),
        contentType: u.contentType,
      });
    }
    return {
      completed,
      committedBytes: u.committedBytes,
      statusCode: completed ? 200 : 308,
    };
  }

  async queryResumableUploadOffset(params: {
    uploadUri: string;
    totalBytes: number;
  }): Promise<{ completed: boolean; committedBytes: number }> {
    const u = this.uploads.get(params.uploadUri);
    if (!u) throw new Error('Upload session missing');
    return {
      completed: u.committedBytes >= params.totalBytes,
      committedBytes: u.committedBytes,
    };
  }

  async verifyPersistedObject(params: {
    objectKey: string;
    expectedSizeBytes?: number;
  }): Promise<VerifiedGcsObjectResult> {
    const obj = this.objects.get(params.objectKey);
    if (!obj) {
      return {
        persisted: false,
        objectKey: params.objectKey,
        sizeBytes: 0,
        contentType: null,
        etag: null,
        crc32c: null,
        md5Hash: null,
        verifiedAt: new Date().toISOString(),
        error: 'Objeto ausente',
      };
    }
    if (
      typeof params.expectedSizeBytes === 'number' &&
      obj.bytes.byteLength !== params.expectedSizeBytes
    ) {
      return {
        persisted: false,
        objectKey: params.objectKey,
        sizeBytes: obj.bytes.byteLength,
        contentType: obj.contentType,
        etag: null,
        crc32c: null,
        md5Hash: null,
        verifiedAt: new Date().toISOString(),
        error: 'Tamanho divergente',
      };
    }
    return {
      persisted: true,
      objectKey: params.objectKey,
      sizeBytes: obj.bytes.byteLength,
      contentType: obj.contentType,
      etag: 'etag-1',
      crc32c: 'crc-1',
      md5Hash: 'md5-1',
      verifiedAt: new Date().toISOString(),
    };
  }

  async readObjectRange(params: {
    objectKey: string;
    start: number;
    endExclusive: number;
  }): Promise<Uint8Array> {
    const obj = this.objects.get(params.objectKey);
    if (!obj) throw new Error('OBJECT_NOT_FOUND');
    return obj.bytes.subarray(params.start, params.endExclusive);
  }

  async storeAttachmentObject(params: {
    objectKey: string;
    data: Uint8Array;
    mimeType: string;
    metadata?: Record<string, string>;
  }): Promise<{ stored: boolean; objectKey: string; sizeBytes: number }> {
    this.objects.set(params.objectKey, {
      bytes: params.data.slice(),
      contentType: params.mimeType,
      metadata: params.metadata,
    });
    return {
      stored: true,
      objectKey: params.objectKey,
      sizeBytes: params.data.byteLength,
    };
  }

  async openObjectReadStream(params: {
    objectKey: string;
  }): Promise<{ stream: NodeJS.ReadableStream; sizeBytes: number; contentType: string }> {
    const obj = this.objects.get(params.objectKey);
    if (!obj) throw new Error('OBJECT_NOT_FOUND');
    return {
      stream: Readable.from([Buffer.from(obj.bytes)]),
      sizeBytes: obj.bytes.byteLength,
      contentType: obj.contentType,
    };
  }
}

function makeTestApp(storage: InMemoryBackupStorage) {
  const service = new BackupImportService({ storage });
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const testAuthMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const authReq = req as AuthenticatedRequest;
    if (authHeader === 'Bearer owner-token') {
      authReq.isDevBypass = false;
      authReq.verifiedByIdToken = true;
      authReq.authUser = {
        id: 'db-owner-1',
        firebaseUid: 'uid-owner-1',
        email: 'fabio@example.com',
        displayName: 'Fábio Teraoka',
        photoUrl: null,
        role: 'owner',
      };
      next();
      return;
    }
    if (authHeader === 'Bearer other-user-token') {
      authReq.isDevBypass = false;
      authReq.verifiedByIdToken = true;
      authReq.authUser = {
        id: 'db-other-2',
        firebaseUid: 'uid-other-2',
        email: 'other@example.com',
        displayName: 'Outro',
        photoUrl: null,
        role: 'owner',
      };
      next();
      return;
    }
    if (authHeader === 'Bearer dev-bypass-token') {
      authReq.isDevBypass = true;
      authReq.verifiedByIdToken = false;
      authReq.authUser = {
        id: 'db-owner-1',
        firebaseUid: 'uid-owner-1',
        email: 'fabio@example.com',
        displayName: 'Dev',
        photoUrl: null,
        role: 'owner',
      };
      next();
      return;
    }
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token ausente.' });
  };

  app.use(
    '/api/backup-imports',
    createBackupImportRoutes({
      service,
      authMiddleware: testAuthMiddleware,
    })
  );

  return { app, service };
}

async function withServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// 9a. Bloqueio explícito quando GCS não está configurado
test('[Backup Integration] Bloqueia início de sessão com HTTP 424 GCS_NOT_CONFIGURED quando bucket não existe', async () => {
  const storage = new InMemoryBackupStorage();
  storage.ready = false;
  storage.blockerCode = 'GCS_NOT_CONFIGURED';
  const { app } = makeTestApp(storage);

  await withServer(app, async (baseUrl) => {
    const statusRes = await fetch(`${baseUrl}/api/backup-imports/storage-status`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { ready: boolean; blockerCode: string };
    assert.equal(statusBody.ready, false);
    assert.equal(statusBody.blockerCode, 'GCS_NOT_CONFIGURED');

    const createRes = await fetch(`${baseUrl}/api/backup-imports/sessions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        originalFilename: 'backup.zip',
        mimeType: 'application/zip',
        expectedSizeBytes: 1024,
        zipSha256: 'a'.repeat(64),
        originSelection: 'auto',
      }),
    });
    assert.equal(createRes.status, 424);
    const errBody = (await createRes.json()) as { error: string };
    assert.equal(errBody.error, 'GCS_NOT_CONFIGURED');
  });
});

// 9b, 10, 12, 16. Fluxo completo: upload retomável em chunks com interrupção, verificação GCS, extração por Range, paginação, download privado e isolamento de acesso
test('[Backup Integration] Upload retomável com pausa/retomada, extração GCS por Range, anexos, paginação e isolamento de acesso', async () => {
  const storage = new InMemoryBackupStorage();
  const { app } = makeTestApp(storage);

  const chatGptJson = [
    {
      id: 'conv-int-1',
      title: 'Conversa 1',
      create_time: 1710000000,
      current_node: 'n2',
      mapping: {
        n1: {
          id: 'n1',
          parent: null,
          children: ['n2'],
          message: {
            id: 'n1',
            author: { role: 'user' },
            create_time: 1710000001,
            content: { content_type: 'text', parts: ['Olá'] },
            metadata: { attachments: [{ id: 'file-a1', name: 'foto.png', mime_type: 'image/png', size: 4 }] },
          },
        },
        n2: {
          id: 'n2',
          parent: 'n1',
          children: [],
          message: {
            id: 'n2',
            author: { role: 'assistant' },
            create_time: 1710000002,
            content: { content_type: 'text', parts: ['Oi!'] },
          },
        },
      },
    },
    {
      id: 'conv-int-2',
      title: 'Conversa 2',
      create_time: 1710000100,
      current_node: 'm1',
      mapping: {
        m1: {
          id: 'm1',
          parent: null,
          children: [],
          message: {
            id: 'm1',
            author: { role: 'user' },
            create_time: 1710000101,
            content: { content_type: 'text', parts: ['Segunda conversa'] },
          },
        },
      },
    },
  ];

  const zipBytes = buildSyntheticZip([
    { path: 'export_manifest.json', data: '{"v":1}' },
    { path: 'conversations-000.json', data: JSON.stringify(chatGptJson), compress: true },
    { path: 'file-a1-foto.png', data: new Uint8Array([137, 80, 78, 71]) },
  ]);
  const zipSha = sha256BytesSync(zipBytes);
  const splitPoint = Math.floor(zipBytes.byteLength / 2);

  await withServer(app, async (baseUrl) => {
    // 16a: Bloqueia acesso sem token e com DEV_AUTH_BYPASS
    const noAuth = await fetch(`${baseUrl}/api/backup-imports/storage-status`);
    assert.equal(noAuth.status, 401);

    const devBypass = await fetch(`${baseUrl}/api/backup-imports/storage-status`, {
      headers: { Authorization: 'Bearer dev-bypass-token' },
    });
    assert.equal(devBypass.status, 403);
    const devErr = (await devBypass.json()) as { error: string };
    assert.equal(devErr.error, 'AUTH_TOKEN_REQUIRED');

    // Criar sessão
    const createRes = await fetch(`${baseUrl}/api/backup-imports/sessions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        originalFilename: 'chatgpt-backup.zip',
        mimeType: 'application/zip',
        expectedSizeBytes: zipBytes.byteLength,
        zipSha256: zipSha,
        originSelection: 'auto',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { sessionId: string; objectKey: string };
    assert.ok(created.objectKey.startsWith('originals/backups/'));

    // 16b: Outro usuário NÃO consegue consultar ou enviar chunk nessa sessão
    const otherUserRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}`,
      { headers: { Authorization: 'Bearer other-user-token' } }
    );
    assert.equal(otherUserRes.status, 403);

    // 10a: Enviar apenas a primeira metade (simular interrupção)
    const part1 = zipBytes.subarray(0, splitPoint);
    const chunk1Res = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}/chunk`,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer owner-token',
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-${splitPoint - 1}/${zipBytes.byteLength}`,
        },
        body: Buffer.from(part1),
      }
    );
    assert.equal(chunk1Res.status, 200);
    const c1Body = (await chunk1Res.json()) as { committedBytes: number; completed: boolean };
    assert.equal(c1Body.committedBytes, splitPoint);
    assert.equal(c1Body.completed, false);

    // 10b: Consultar offset retomável e enviar a segunda metade a partir do offset
    const progressRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(progressRes.status, 200);
    const prog = (await progressRes.json()) as { committedBytes: number; completed: boolean };
    assert.equal(prog.committedBytes, splitPoint);
    assert.equal(prog.completed, false);

    const part2 = zipBytes.subarray(prog.committedBytes);
    const chunk2Res = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}/chunk`,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer owner-token',
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes ${prog.committedBytes}-${zipBytes.byteLength - 1}/${zipBytes.byteLength}`,
        },
        body: Buffer.from(part2),
      }
    );
    assert.equal(chunk2Res.status, 200);
    const c2Body = (await chunk2Res.json()) as { committedBytes: number; completed: boolean };
    assert.equal(c2Body.committedBytes, zipBytes.byteLength);
    assert.equal(c2Body.completed, true);

    // Completar e verificar persistência real no GCS
    const completeRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}/complete`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-token' },
      }
    );
    assert.equal(completeRes.status, 200);
    const completeBody = (await completeRes.json()) as { verified: boolean; objectKey: string };
    assert.equal(completeBody.verified, true);

    // Extrair lendo o ZIP direto do GCS por faixa de bytes
    const extractRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}/extract`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ preserveAttachmentsInGcs: true }),
      }
    );
    assert.equal(extractRes.status, 200);
    const extBody = (await extractRes.json()) as {
      detectedOrigin: string;
      counts: { conversations: number; attachments: number };
      payload: {
        attachments: Array<{ storageObjectKey: string | null }>;
      };
    };
    assert.equal(extBody.detectedOrigin, 'chatgpt');
    assert.equal(extBody.counts.conversations, 2);
    assert.equal(extBody.counts.attachments, 1);
    const attKey = extBody.payload.attachments[0].storageObjectKey;
    assert.ok(attKey && attKey.startsWith('attachments/backups/'));

    // Paginação via /items
    const page1 = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}/items?kind=conversations&offset=0&limit=1`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(page1.status, 200);
    const page1Body = (await page1.json()) as { items: unknown[]; total: number; hasMore: boolean };
    assert.equal(page1Body.items.length, 1);
    assert.equal(page1Body.total, 2);
    assert.equal(page1Body.hasMore, true);

    // Download privado autenticado do ZIP original + verificação de SHA-256
    const dlRes = await fetch(
      `${baseUrl}/api/backup-imports/objects/download?key=${encodeURIComponent(created.objectKey)}`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
    assert.equal(sha256BytesSync(dlBytes), zipSha);

    // Bloqueia key fora do prefixo autorizado
    const badKeyRes = await fetch(
      `${baseUrl}/api/backup-imports/objects/download?key=${encodeURIComponent('../secrets/key.pem')}`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(badKeyRes.status, 400);
  });
});

// 13 & 14. Grok security filter & NotebookLM preservation via BackupImportService
test('[Backup Integration] BackupImportService bloqueia uploads de arquivos sensíveis Grok e preserva fontes NotebookLM no GCS', async () => {
  const storage = new InMemoryBackupStorage();
  const service = new BackupImportService({ storage });

  // Parte A: Grok com arquivos sensíveis
  const grokZip = buildSyntheticZip([
    {
      path: 'prod-grok-backend.json',
      data: JSON.stringify({
        conversations: [
          {
            conversation: { id: 'g1', title: 'Grok 1' },
            responses: [{ _id: 'm1', sender: 'human', message: 'Oi Grok' }],
          },
        ],
      }),
    },
    { path: 'prod-mc-auth-mgmt-api.json', data: '{"token":"SHOULD_NEVER_UPLOAD"}' },
    { path: 'prod-mc-billing.json', data: '{"invoice":"SHOULD_NEVER_UPLOAD"}' },
  ]);

  const gSession = await service.createUploadSession({
    ownerUid: 'u1',
    originalFilename: 'grok.zip',
    mimeType: 'application/zip',
    expectedSizeBytes: grokZip.byteLength,
    zipSha256: sha256BytesSync(grokZip),
    originSelection: 'auto',
  });
  await service.uploadChunk({
    sessionId: gSession.id,
    ownerUid: 'u1',
    startByte: 0,
    endByteInclusive: grokZip.byteLength - 1,
    totalBytes: grokZip.byteLength,
    chunk: grokZip,
  });
  await service.completeAndVerifyUpload(gSession.id, 'u1');
  const gExtracted = await service.extractVerifiedBackup({ sessionId: gSession.id, ownerUid: 'u1' });

  assert.equal(gExtracted.result.securityIgnoredFiles.length, 2);
  for (const [key, obj] of storage.objects.entries()) {
    if (key.startsWith('attachments/backups/')) {
      const txt = new TextDecoder().decode(obj.bytes);
      assert.ok(!txt.includes('SHOULD_NEVER_UPLOAD'));
    }
  }

  // Parte B: Takeout com NotebookLM PDF preservado no GCS
  const pdfHeader = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const takeoutZip = buildSyntheticZip([
    { path: 'Takeout/NotebookLM/Caderno Defesa/edital.pdf', data: pdfHeader },
    { path: 'Takeout/NotebookLM/Caderno Defesa/resumo.txt', data: 'Resumo textual válido.' },
  ]);

  const tSession = await service.createUploadSession({
    ownerUid: 'u1',
    originalFilename: 'takeout.zip',
    mimeType: 'application/zip',
    expectedSizeBytes: takeoutZip.byteLength,
    zipSha256: sha256BytesSync(takeoutZip),
    originSelection: 'auto',
  });
  await service.uploadChunk({
    sessionId: tSession.id,
    ownerUid: 'u1',
    startByte: 0,
    endByteInclusive: takeoutZip.byteLength - 1,
    totalBytes: takeoutZip.byteLength,
    chunk: takeoutZip,
  });
  await service.completeAndVerifyUpload(tSession.id, 'u1');
  const tExtracted = await service.extractVerifiedBackup({ sessionId: tSession.id, ownerUid: 'u1' });

  assert.equal(tExtracted.result.notebooks.length, 1);
  const pdfSrc = tExtracted.result.notebooks[0].sources.find((s) => s.sourceType === 'pdf')!;
  assert.ok(pdfSrc.storageObjectKey && pdfSrc.storageObjectKey.startsWith('attachments/backups/'));
  assert.ok(pdfSrc.limitationNote);
  const storedPdf = storage.objects.get(pdfSrc.storageObjectKey!);
  assert.ok(storedPdf);
  assert.deepEqual(storedPdf.bytes, pdfHeader);
});
