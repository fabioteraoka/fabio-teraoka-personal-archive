import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AuthenticatedRequest } from '../../src/server/authorization/requireAdmin.ts';
import { createBackupImportRoutes } from '../../src/server/routes/backupImportRoutes.ts';
import { BackupImportService } from '../../src/server/services/backupImportService.ts';
import {
  InMemoryBackupSessionStore,
  type IBackupSessionStore,
} from '../../src/server/services/backupSessionStore.ts';
import {
  ResumableUploadExpiredError,
  type BackupStorageReadiness,
  type IAttachmentWriteStream,
  type IBackupStorageService,
  type ResumableChunkResult,
  type StorageStatus,
  type VerifiedGcsObjectResult,
} from '../../src/server/storage/StorageService.ts';
import { sha256BytesSync } from '../../src/shared/backup/sha256Stream.ts';
import { DEFAULT_BACKUP_ZIP_LIMITS } from '../../src/shared/backup/types.ts';
import { buildSyntheticZip } from '../helpers/zipBuilder.ts';

class InMemoryBackupStorage implements IBackupStorageService {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType: string; metadata?: Record<string, string> }
  >();
  readonly uploads = new Map<
    string,
    {
      objectKey: string;
      contentType: string;
      expectedSizeBytes: number;
      buffer: Uint8Array;
      committedBytes: number;
      expired?: boolean;
    }
  >();
  readonly streamWrites: Array<{ objectKey: string; chunkCount: number; aborted: boolean; finalized: boolean }> = [];
  private wrappingKey: Buffer = crypto.randomBytes(32);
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
    if (!u || u.expired) {
      throw new ResumableUploadExpiredError('Sessão de upload expirada no GCS.', 410);
    }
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
    if (!u || u.expired) {
      throw new ResumableUploadExpiredError('Sessão de upload expirada no GCS.', 410);
    }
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
      customMetadata: obj.metadata,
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

  openAttachmentWriteStream(params: {
    objectKey: string;
    mimeType: string;
    metadata?: Record<string, string>;
  }): IAttachmentWriteStream {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let closed = false;
    const record = { objectKey: params.objectKey, chunkCount: 0, aborted: false, finalized: false };
    this.streamWrites.push(record);

    return {
      write: async (chunk: Uint8Array) => {
        if (closed) throw new Error('Stream já encerrado.');
        chunks.push(chunk.slice());
        totalBytes += chunk.byteLength;
        record.chunkCount += 1;
      },
      abort: async () => {
        closed = true;
        record.aborted = true;
        chunks.length = 0;
      },
      finalize: async (finalMetadata?: Record<string, string>) => {
        if (closed) throw new Error('Stream abortado antes da finalização.');
        closed = true;
        record.finalized = true;
        const out = new Uint8Array(totalBytes);
        let pos = 0;
        for (const c of chunks) {
          out.set(c, pos);
          pos += c.byteLength;
        }
        this.objects.set(params.objectKey, {
          bytes: out,
          contentType: params.mimeType,
          metadata: { ...(params.metadata ?? {}), ...(finalMetadata ?? {}) },
        });
        return {
          stored: true,
          objectKey: params.objectKey,
          sizeBytes: totalBytes,
        };
      },
    };
  }

  async storeAttachmentObject(params: {
    objectKey: string;
    data: Uint8Array;
    mimeType: string;
    metadata?: Record<string, string>;
  }): Promise<{ stored: boolean; objectKey: string; sizeBytes: number }> {
    const writer = this.openAttachmentWriteStream({
      objectKey: params.objectKey,
      mimeType: params.mimeType,
      metadata: params.metadata,
    });
    await writer.write(params.data);
    return writer.finalize();
  }

  async storeCompressedJsonObject(params: {
    objectKey: string;
    data: unknown;
    metadata?: Record<string, string>;
  }): Promise<{ objectKey: string; sha256: string; compressedBytes: number }> {
    const jsonBuf = Buffer.from(JSON.stringify(params.data), 'utf8');
    const gz = zlib.gzipSync(jsonBuf);
    const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
    this.objects.set(params.objectKey, {
      bytes: new Uint8Array(gz),
      contentType: 'application/gzip',
      metadata: { ...(params.metadata ?? {}), sha256 },
    });
    return {
      objectKey: params.objectKey,
      sha256,
      compressedBytes: gz.byteLength,
    };
  }

  async readCompressedJsonObject<T = unknown>(params: {
    objectKey: string;
    expectedSha256?: string;
  }): Promise<T> {
    const obj = this.objects.get(params.objectKey);
    if (!obj) throw new Error('EXTRACTED_OBJECT_NOT_FOUND');
    const actualSha = crypto.createHash('sha256').update(obj.bytes).digest('hex');
    if (params.expectedSha256 && actualSha !== params.expectedSha256) {
      throw new Error('EXTRACTED_SHA256_MISMATCH');
    }
    const raw = zlib.gunzipSync(Buffer.from(obj.bytes)).toString('utf8');
    return JSON.parse(raw) as T;
  }

  async getOrCreateSessionWrappingKey(): Promise<Buffer> {
    return this.wrappingKey;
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

function makeTestApp(
  storage: InMemoryBackupStorage,
  options?: {
    sessionStore?: IBackupSessionStore;
    sessionSecret?: string;
    limits?: typeof DEFAULT_BACKUP_ZIP_LIMITS;
  }
) {
  const sessionStore = options?.sessionStore ?? new InMemoryBackupSessionStore();
  const service = new BackupImportService({
    storage,
    sessionStore,
    sessionSecret: options?.sessionSecret ?? 'test-cloud-run-session-secret-32chars!!',
    getLimits: () => options?.limits ?? DEFAULT_BACKUP_ZIP_LIMITS,
  });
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

  return { app, service, sessionStore };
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

// 9b, 10, 12, 16. Fluxo completo + proteção da URI cifrada no store e isolamento de acesso
test('[Backup Integration] Upload retomável, extração GCS por Range, streaming de anexos, paginação e URI cifrada sem exposição', async () => {
  const storage = new InMemoryBackupStorage();
  const sessionStore = new InMemoryBackupSessionStore();
  const { app } = makeTestApp(storage, { sessionStore });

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
    const noAuth = await fetch(`${baseUrl}/api/backup-imports/storage-status`);
    assert.equal(noAuth.status, 401);

    const devBypass = await fetch(`${baseUrl}/api/backup-imports/storage-status`, {
      headers: { Authorization: 'Bearer dev-bypass-token' },
    });
    assert.equal(devBypass.status, 403);
    const devErr = (await devBypass.json()) as { error: string };
    assert.equal(devErr.error, 'AUTH_TOKEN_REQUIRED');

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
    const createdText = await createRes.text();
    assert.ok(!createdText.includes('memory://upload/'));
    assert.ok(!createdText.includes('uploadUriEncrypted'));
    assert.ok(!createdText.includes('uploadUriSha256'));
    const created = JSON.parse(createdText) as { sessionId: string; objectKey: string };
    assert.ok(created.objectKey.startsWith('originals/backups/'));

    // Verifica que no sessionStore a uploadUri NÃO está em texto puro e está cifrada com enc:v1:
    const persistedRaw = sessionStore.docs.get(created.sessionId);
    assert.ok(persistedRaw);
    assert.ok(!persistedRaw.includes('memory://upload/'));
    const persistedObj = JSON.parse(persistedRaw) as { uploadUriEncrypted: string; uploadUriSha256: string };
    assert.ok(persistedObj.uploadUriEncrypted.startsWith('enc:v1:'));
    assert.match(persistedObj.uploadUriSha256, /^[a-f0-9]{64}$/);

    // Outro usuário não acessa a sessão
    const otherUserRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}`,
      { headers: { Authorization: 'Bearer other-user-token' } }
    );
    assert.equal(otherUserRes.status, 403);

    // Enviar metade 1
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

    // Consultar progresso (sem expor URI)
    const progressRes = await fetch(
      `${baseUrl}/api/backup-imports/sessions/${created.sessionId}`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(progressRes.status, 200);
    const progressText = await progressRes.text();
    assert.ok(!progressText.includes('memory://upload/'));
    assert.ok(!progressText.includes('uploadUriEncrypted'));
    const prog = JSON.parse(progressText) as { committedBytes: number; completed: boolean };
    assert.equal(prog.committedBytes, splitPoint);
    assert.equal(prog.completed, false);

    // Enviar metade 2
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

    // Completar e verificar GCS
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

    // Extrair usando streaming de anexo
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
        attachments: Array<{ storageObjectKey: string | null; sha256Hash: string | null }>;
      };
    };
    assert.equal(extBody.detectedOrigin, 'chatgpt');
    assert.equal(extBody.counts.conversations, 2);
    assert.equal(extBody.counts.attachments, 1);
    const attKey = extBody.payload.attachments[0].storageObjectKey;
    assert.ok(attKey && attKey.startsWith('attachments/backups/'));
    assert.equal(
      extBody.payload.attachments[0].sha256Hash,
      sha256BytesSync(new Uint8Array([137, 80, 78, 71]))
    );
    assert.ok(storage.streamWrites.some((w) => w.objectKey === attKey && w.finalized && !w.aborted));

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

    // Bloqueia key fora do prefixo autorizado (inclui extracted/ e _internal/)
    for (const forbiddenKey of [
      '../secrets/key.pem',
      '_internal/backup-session-wrapping-key.bin',
      `extracted/backups/${zipSha.slice(0, 16)}/${created.sessionId}.json.gz`,
    ]) {
      const badKeyRes = await fetch(
        `${baseUrl}/api/backup-imports/objects/download?key=${encodeURIComponent(forbiddenKey)}`,
        { headers: { Authorization: 'Bearer owner-token' } }
      );
      assert.equal(badKeyRes.status, 400);
    }
  });
});

// 17. Reinicialização / múltiplas instâncias no Cloud Run, expiração de URI e autorecuperação
test('[Backup Integration] Sobrevive a reinicialização de instâncias Cloud Run, recupera URI expirada e auto-reextrai cache GCS removido', async () => {
  const sharedStorage = new InMemoryBackupStorage();
  const sharedSessionStore = new InMemoryBackupSessionStore();
  const sharedSecret = 'cloud-run-shared-secret-32-chars-minimum';

  const convJson = [
    {
      id: 'restart-conv-1',
      title: 'Conversa após reinicialização',
      create_time: 1710000000,
      current_node: 'm2',
      mapping: {
        m1: {
          id: 'm1',
          parent: null,
          children: ['m2'],
          message: {
            id: 'm1',
            author: { role: 'user' },
            create_time: 1710000001,
            content: { content_type: 'text', parts: ['Teste multi-instância'] },
            metadata: { attachments: [{ id: 'att-r1', name: 'doc.txt', mime_type: 'text/plain', size: 11 }] },
          },
        },
        m2: {
          id: 'm2',
          parent: 'm1',
          children: [],
          message: {
            id: 'm2',
            author: { role: 'assistant' },
            create_time: 1710000002,
            content: { content_type: 'text', parts: ['Confirmado!'] },
          },
        },
      },
    },
  ];
  const zipBytes = buildSyntheticZip([
    { path: 'export_manifest.json', data: '{"v":1}' },
    { path: 'conversations-000.json', data: JSON.stringify(convJson), compress: true },
    { path: 'att-r1-doc.txt', data: 'anexo-teste' },
  ]);
  const zipSha = sha256BytesSync(zipBytes);
  const split = Math.floor(zipBytes.byteLength / 2);

  let sessionId = '';
  let originalUploadUri = '';

  // Instância 1: cria sessão e envia metade 1 antes de ser desligada ("reinicialização")
  const inst1 = makeTestApp(sharedStorage, {
    sessionStore: sharedSessionStore,
    sessionSecret: sharedSecret,
  });
  await withServer(inst1.app, async (baseUrl1) => {
    const createRes = await fetch(`${baseUrl1}/api/backup-imports/sessions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originalFilename: 'restart-test.zip',
        mimeType: 'application/zip',
        expectedSizeBytes: zipBytes.byteLength,
        zipSha256: zipSha,
        originSelection: 'auto',
      }),
    });
    assert.equal(createRes.status, 201);
    sessionId = ((await createRes.json()) as { sessionId: string }).sessionId;
    originalUploadUri = Array.from(sharedStorage.uploads.keys())[0];

    const chunk1Res = await fetch(`${baseUrl1}/api/backup-imports/sessions/${sessionId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes 0-${split - 1}/${zipBytes.byteLength}`,
      },
      body: Buffer.from(zipBytes.subarray(0, split)),
    });
    assert.equal(chunk1Res.status, 200);
  });

  // Simula expiração da URI retomável do GCS enquanto instância 1 estava fora do ar
  const uploadEntry = sharedStorage.uploads.get(originalUploadUri);
  assert.ok(uploadEntry);
  uploadEntry.expired = true;

  // Instância 2 (processo novo sem Map em memória): detecta expiração (410), regenera URI via recover-upload, termina upload e extrai
  const inst2 = makeTestApp(sharedStorage, {
    sessionStore: sharedSessionStore,
    sessionSecret: sharedSecret,
  });
  let extractedGcsKey = '';

  await withServer(inst2.app, async (baseUrl2) => {
    const expiredChunkRes = await fetch(`${baseUrl2}/api/backup-imports/sessions/${sessionId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${split}-${zipBytes.byteLength - 1}/${zipBytes.byteLength}`,
      },
      body: Buffer.from(zipBytes.subarray(split)),
    });
    assert.equal(expiredChunkRes.status, 410);

    const progAfter410 = await fetch(`${baseUrl2}/api/backup-imports/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer owner-token' },
    });
    const progJson = (await progAfter410.json()) as { uploadSessionExpired: boolean };
    assert.equal(progJson.uploadSessionExpired, true);

    const recoverRes = await fetch(
      `${baseUrl2}/api/backup-imports/sessions/${sessionId}/recover-upload`,
      { method: 'POST', headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(recoverRes.status, 200);
    const recJson = (await recoverRes.json()) as { uploadSessionExpired: boolean; committedBytes: number };
    assert.equal(recJson.uploadSessionExpired, false);
    assert.equal(recJson.committedBytes, 0);

    // Reenvia o ZIP completo na nova URI retomável e conclui
    const fullChunkRes = await fetch(`${baseUrl2}/api/backup-imports/sessions/${sessionId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes 0-${zipBytes.byteLength - 1}/${zipBytes.byteLength}`,
      },
      body: Buffer.from(zipBytes),
    });
    assert.equal(fullChunkRes.status, 200);

    const completeRes = await fetch(`${baseUrl2}/api/backup-imports/sessions/${sessionId}/complete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token' },
    });
    assert.equal(completeRes.status, 200);

    const extractRes = await fetch(`${baseUrl2}/api/backup-imports/sessions/${sessionId}/extract`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ preserveAttachmentsInGcs: true }),
    });
    assert.equal(extractRes.status, 200);

    extractedGcsKey = `extracted/backups/${zipSha.slice(0, 16)}/${sessionId}.json.gz`;
    assert.ok(sharedStorage.objects.has(extractedGcsKey));
  });

  // Remove o JSON extraído do GCS para testar autorecuperação na Instância 3
  sharedStorage.objects.delete(extractedGcsKey);

  // Instância 3 (outro processo zerado): /items auto-reextrai do ZIP original no GCS e responde 200
  const inst3 = makeTestApp(sharedStorage, {
    sessionStore: sharedSessionStore,
    sessionSecret: sharedSecret,
  });
  await withServer(inst3.app, async (baseUrl3) => {
    const itemsRes = await fetch(
      `${baseUrl3}/api/backup-imports/sessions/${sessionId}/items?kind=conversations&offset=0&limit=10`,
      { headers: { Authorization: 'Bearer owner-token' } }
    );
    assert.equal(itemsRes.status, 200);
    const itemsBody = (await itemsRes.json()) as {
      items: Array<{ externalConversationId: string }>;
      total: number;
    };
    assert.equal(itemsBody.total, 1);
    assert.equal(itemsBody.items[0].externalConversationId, 'restart-conv-1');
  });
});

// 18. Streaming de anexo aborta imediatamente ao detectar ZIP bomb durante descompactação
test('[Backup Integration] Streaming de anexo aborta writer sem gravar objeto parcial ao detectar ZIP bomb', async () => {
  const storage = new InMemoryBackupStorage();
  const bombData = new Uint8Array(2 * 1024 * 1024); // 2 MiB de zeros altamente compressíveis
  const chatJson = [
    {
      id: 'conv-bomb',
      title: 'Conversa com anexo bomb',
      create_time: 1710000000,
      current_node: 'm1',
      mapping: {
        m1: {
          id: 'm1',
          parent: null,
          children: [],
          message: {
            id: 'm1',
            author: { role: 'user' },
            create_time: 1710000001,
            content: { content_type: 'text', parts: ['Veja anexo'] },
            metadata: { attachments: [{ id: 'file-bomb', name: 'zeros.bin', mime_type: 'application/octet-stream', size: 512 }] },
          },
        },
      },
    },
  ];
  const zipBytes = buildSyntheticZip([
    { path: 'export_manifest.json', data: '{"v":1}' },
    { path: 'conversations-000.json', data: JSON.stringify(chatJson), compress: true },
    {
      path: 'file-bomb-zeros.bin',
      data: bombData,
      compress: true,
      overrideUncompressedSize: 512,
    },
  ]);

  const { app } = makeTestApp(storage, {
    limits: {
      ...DEFAULT_BACKUP_ZIP_LIMITS,
      minRatioCheckBytes: 512 * 1024,
      maxExpansionRatio: 20,
    },
  });

  await withServer(app, async (baseUrl) => {
    const createRes = await fetch(`${baseUrl}/api/backup-imports/sessions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originalFilename: 'bomb.zip',
        mimeType: 'application/zip',
        expectedSizeBytes: zipBytes.byteLength,
        zipSha256: sha256BytesSync(zipBytes),
        originSelection: 'auto',
      }),
    });
    assert.equal(createRes.status, 201);
    const { sessionId } = (await createRes.json()) as { sessionId: string };

    const upRes = await fetch(`${baseUrl}/api/backup-imports/sessions/${sessionId}/chunk`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer owner-token',
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes 0-${zipBytes.byteLength - 1}/${zipBytes.byteLength}`,
      },
      body: Buffer.from(zipBytes),
    });
    assert.equal(upRes.status, 200);

    const extractRes = await fetch(`${baseUrl}/api/backup-imports/sessions/${sessionId}/extract`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ preserveAttachmentsInGcs: true }),
    });
    assert.equal(extractRes.status, 422);
    const errBody = (await extractRes.json()) as { error: string };
    assert.equal(errBody.error, 'ZIP_BOMB_DETECTED');

    // Confirma que writer.abort() foi chamado e nenhum anexo parcial foi gravado no storage
    assert.ok(storage.streamWrites.some((w) => w.aborted && !w.finalized));
    for (const key of storage.objects.keys()) {
      assert.ok(!key.startsWith('attachments/backups/'));
    }
  });
});

// 13 & 14. Grok security filter & NotebookLM preservation via BackupImportService
test('[Backup Integration] BackupImportService bloqueia uploads de arquivos sensíveis Grok e preserva fontes NotebookLM no GCS', async () => {
  const storage = new InMemoryBackupStorage();
  const sessionStore = new InMemoryBackupSessionStore();
  const service = new BackupImportService({
    storage,
    sessionStore,
    sessionSecret: 'test-service-secret-32-bytes-ok!!',
  });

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
