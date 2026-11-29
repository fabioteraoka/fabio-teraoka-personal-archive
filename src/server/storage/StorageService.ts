import crypto from 'crypto';
import path from 'path';
import { Storage } from '@google-cloud/storage';
import { getServerConfig } from '../config/env.ts';

export interface StoredObjectResult {
  stored: boolean;
  provider: 'gcs' | 'unconfigured';
  objectKey: string | null;
  sha256Hash: string;
  sizeBytes: number;
  message?: string;
}

export interface StorageStatus {
  driver: string;
  configured: boolean;
  bucketNameConfigured: boolean;
  maxUploadSizeMb: number;
}

export interface StorageConnectionTestResult {
  tested: boolean;
  ok: boolean;
  writeOk: boolean;
  readOk: boolean;
  integrityOk: boolean;
  cleanupOk: boolean;
  probeObjectKey?: string;
  cleanupError?: string;
  latencyMs?: number;
  error?: string;
}

export interface StorageProbeAdapter {
  saveObject(objectKey: string, content: Buffer, contentType: string): Promise<void>;
  readObject(objectKey: string): Promise<Buffer>;
  deleteObject(objectKey: string): Promise<void>;
}

export interface BackupStorageReadiness {
  ready: boolean;
  provider: 'gcs' | 'unconfigured';
  bucketName: string | null;
  blockerCode: 'GCS_NOT_CONFIGURED' | 'GCS_CREDENTIALS_MISSING' | 'GCS_BUCKET_UNREACHABLE' | null;
  message: string | null;
}

export interface ResumableChunkResult {
  completed: boolean;
  committedBytes: number;
  statusCode: number;
}

export interface VerifiedGcsObjectResult {
  persisted: boolean;
  objectKey: string;
  sizeBytes: number;
  contentType: string | null;
  etag: string | null;
  crc32c: string | null;
  md5Hash: string | null;
  verifiedAt: string;
  error?: string;
}

export interface IBackupStorageService {
  getStatus(): StorageStatus;
  verifyBackupStorageReady(): Promise<BackupStorageReadiness>;
  createResumableUploadSession(params: {
    objectKey: string;
    contentType: string;
    expectedSizeBytes: number;
    metadata?: Record<string, string>;
  }): Promise<{ uploadUri: string; objectKey: string }>;
  uploadResumableChunk(params: {
    uploadUri: string;
    startByte: number;
    endByteInclusive: number;
    totalBytes: number;
    chunk: Uint8Array;
  }): Promise<ResumableChunkResult>;
  queryResumableUploadOffset(params: {
    uploadUri: string;
    totalBytes: number;
  }): Promise<{ completed: boolean; committedBytes: number }>;
  verifyPersistedObject(params: {
    objectKey: string;
    expectedSizeBytes?: number;
  }): Promise<VerifiedGcsObjectResult>;
  readObjectRange(params: {
    objectKey: string;
    start: number;
    endExclusive: number;
  }): Promise<Uint8Array>;
  storeAttachmentObject(params: {
    objectKey: string;
    data: Uint8Array;
    mimeType: string;
    metadata?: Record<string, string>;
  }): Promise<{ stored: boolean; objectKey: string; sizeBytes: number }>;
  openObjectReadStream(params: {
    objectKey: string;
  }): Promise<{
    stream: NodeJS.ReadableStream;
    sizeBytes: number;
    contentType: string;
  }>;
}

export interface IStorageService extends IBackupStorageService {
  getStatus(): StorageStatus;
  testConnection(): Promise<StorageConnectionTestResult>;
  computeSha256(buffer: Buffer): string;
  storeOriginalFile(params: {
    buffer: Buffer;
    originalFilename: string;
    mimeType: string;
    sourceKind: string;
  }): Promise<StoredObjectResult>;
  storeProcessedArtifact(params: {
    buffer: Buffer;
    originalObjectKey: string;
    suffix: string;
    mimeType: string;
  }): Promise<{ stored: boolean; objectKey: string | null }>;
}

function sanitizeFilename(filename: string): string {
  const base = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'arquivo';
}

function sanitizeGcsError(err: unknown): string {
  const rawMessage = err instanceof Error ? err.message : 'Falha desconhecida ao acessar o GCS.';
  if (rawMessage.includes('Could not load the default credentials')) {
    return 'Credenciais GCP ausentes (Application Default Credentials / GOOGLE_APPLICATION_CREDENTIALS).';
  }
  return rawMessage.slice(0, 200);
}

function parseRangeHeaderCommittedBytes(rangeHeader: string | null): number {
  if (!rangeHeader) return 0;
  const match = rangeHeader.match(/bytes=\d+-(\d+)/i);
  if (!match) return 0;
  const endByte = Number.parseInt(match[1], 10);
  return Number.isFinite(endByte) && endByte >= 0 ? endByte + 1 : 0;
}

export async function executeStorageProbe(
  adapter: StorageProbeAdapter,
  timeoutMs = 8000
): Promise<StorageConnectionTestResult> {
  const startedAt = Date.now();
  const probeId = crypto.randomUUID();
  const probeObjectKey = `_diagnostics/probe_${Date.now()}_${probeId}.txt`;
  const payload = Buffer.from(
    `ft-archive-gcs-probe:${probeId}:${new Date().toISOString()}\n`,
    'utf8'
  );
  const expectedSha256 = crypto.createHash('sha256').update(payload).digest('hex');

  const withTimeout = <T>(promise: Promise<T>, label: string): Promise<T> =>
    Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Tempo limite excedido (${label}).`)), timeoutMs);
      }),
    ]);

  let writeOk = false;
  let readOk = false;
  let integrityOk = false;
  let cleanupOk = false;
  let cleanupError: string | undefined;

  try {
    await withTimeout(
      adapter.saveObject(probeObjectKey, payload, 'text/plain; charset=utf-8'),
      'gravação no bucket'
    );
    writeOk = true;

    const downloaded = await withTimeout(
      adapter.readObject(probeObjectKey),
      'leitura de verificação no bucket'
    );
    readOk = true;

    const actualSha256 = crypto.createHash('sha256').update(downloaded).digest('hex');
    integrityOk = actualSha256 === expectedSha256;

    try {
      await withTimeout(adapter.deleteObject(probeObjectKey), 'limpeza de arquivo temporário');
      cleanupOk = true;
    } catch (delErr) {
      cleanupOk = false;
      cleanupError = `Arquivo temporário "${probeObjectKey}" gravado, mas a limpeza falhou: ${sanitizeGcsError(delErr)}`;
      console.warn('[GCS Diagnostic] Falha ao remover objeto temporário:', cleanupError);
    }

    if (!integrityOk) {
      return {
        tested: true,
        ok: false,
        writeOk,
        readOk,
        integrityOk: false,
        cleanupOk,
        probeObjectKey,
        cleanupError,
        latencyMs: Date.now() - startedAt,
        error: 'O objeto gravado e lido do GCS apresentou divergência de hash SHA-256.',
      };
    }

    return {
      tested: true,
      ok: true,
      writeOk,
      readOk,
      integrityOk,
      cleanupOk,
      probeObjectKey,
      cleanupError,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (writeOk) {
      try {
        await withTimeout(adapter.deleteObject(probeObjectKey), 'limpeza após falha');
        cleanupOk = true;
      } catch (delErr) {
        cleanupOk = false;
        cleanupError = `Falha na limpeza de "${probeObjectKey}": ${sanitizeGcsError(delErr)}`;
        console.warn('[GCS Diagnostic] Falha na limpeza após erro:', cleanupError);
      }
    }

    return {
      tested: true,
      ok: false,
      writeOk,
      readOk,
      integrityOk,
      cleanupOk,
      probeObjectKey: writeOk ? probeObjectKey : undefined,
      cleanupError,
      latencyMs: Date.now() - startedAt,
      error: sanitizeGcsError(err),
    };
  }
}

class GoogleCloudStorageService implements IStorageService {
  private readonly storage: Storage | null = null;
  private readonly bucketName: string | null;
  private readonly maxUploadSizeMb: number;
  private readonly maxBackupZipMb: number;

  constructor() {
    const config = getServerConfig();
    this.bucketName = config.gcsBucketName;
    this.maxUploadSizeMb = config.maxUploadSizeMb;
    this.maxBackupZipMb = config.maxBackupZipMb ?? 2048;

    if (this.bucketName) {
      this.storage = new Storage();
    }
  }

  getStatus(): StorageStatus {
    return {
      driver: 'gcs',
      configured: Boolean(this.bucketName && this.storage),
      bucketNameConfigured: Boolean(this.bucketName),
      maxUploadSizeMb: Math.max(this.maxUploadSizeMb, this.maxBackupZipMb),
    };
  }

  async verifyBackupStorageReady(): Promise<BackupStorageReadiness> {
    if (!this.bucketName || !this.storage) {
      return {
        ready: false,
        provider: 'unconfigured',
        bucketName: null,
        blockerCode: 'GCS_NOT_CONFIGURED',
        message:
          'Google Cloud Storage privado não configurado (GCS_BUCKET_NAME ausente). A preservação de ZIPs originais e anexos requer um bucket GCS válido.',
      };
    }

    try {
      const bucket = this.storage.bucket(this.bucketName);
      const [exists] = await bucket.exists();
      if (!exists) {
        return {
          ready: false,
          provider: 'gcs',
          bucketName: this.bucketName,
          blockerCode: 'GCS_BUCKET_UNREACHABLE',
          message: `Bucket GCS "${this.bucketName}" não existe ou não está acessível pela conta de serviço atual.`,
        };
      }
      return {
        ready: true,
        provider: 'gcs',
        bucketName: this.bucketName,
        blockerCode: null,
        message: null,
      };
    } catch (err) {
      const msg = sanitizeGcsError(err);
      const isCreds = msg.includes('Credenciais GCP ausentes') || msg.includes('default credentials');
      return {
        ready: false,
        provider: 'gcs',
        bucketName: this.bucketName,
        blockerCode: isCreds ? 'GCS_CREDENTIALS_MISSING' : 'GCS_BUCKET_UNREACHABLE',
        message: msg,
      };
    }
  }

  async createResumableUploadSession(params: {
    objectKey: string;
    contentType: string;
    expectedSizeBytes: number;
    metadata?: Record<string, string>;
  }): Promise<{ uploadUri: string; objectKey: string }> {
    if (!this.storage || !this.bucketName) {
      throw new Error('GCS_NOT_CONFIGURED: Bucket GCS não configurado para upload retomável.');
    }

    const bucket = this.storage.bucket(this.bucketName);
    const file = bucket.file(params.objectKey);
    const [uploadUri] = await file.createResumableUpload({
      metadata: {
        contentType: params.contentType,
        metadata: params.metadata,
      },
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
    const bodyCopy = new Uint8Array(params.chunk.byteLength);
    bodyCopy.set(params.chunk);
    const response = await fetch(params.uploadUri, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bodyCopy.byteLength),
        'Content-Range': `bytes ${params.startByte}-${params.endByteInclusive}/${params.totalBytes}`,
      },
      body: bodyCopy,
    });

    if (response.status === 200 || response.status === 201) {
      return {
        completed: true,
        committedBytes: params.totalBytes,
        statusCode: response.status,
      };
    }

    if (response.status === 308) {
      const committed = parseRangeHeaderCommittedBytes(response.headers.get('range'));
      return {
        completed: false,
        committedBytes: Math.max(committed, params.endByteInclusive + 1),
        statusCode: 308,
      };
    }

    const detail = await response.text().catch(() => '');
    throw new Error(
      `Falha ao enviar chunk ao GCS (HTTP ${response.status}): ${detail.slice(0, 200)}`
    );
  }

  async queryResumableUploadOffset(params: {
    uploadUri: string;
    totalBytes: number;
  }): Promise<{ completed: boolean; committedBytes: number }> {
    const response = await fetch(params.uploadUri, {
      method: 'PUT',
      headers: {
        'Content-Range': `bytes */${params.totalBytes}`,
        'Content-Length': '0',
      },
    });

    if (response.status === 200 || response.status === 201) {
      return { completed: true, committedBytes: params.totalBytes };
    }
    if (response.status === 308) {
      return {
        completed: false,
        committedBytes: parseRangeHeaderCommittedBytes(response.headers.get('range')),
      };
    }
    throw new Error(`Não foi possível consultar o progresso do upload retomável (HTTP ${response.status}).`);
  }

  async verifyPersistedObject(params: {
    objectKey: string;
    expectedSizeBytes?: number;
  }): Promise<VerifiedGcsObjectResult> {
    if (!this.storage || !this.bucketName) {
      return {
        persisted: false,
        objectKey: params.objectKey,
        sizeBytes: 0,
        contentType: null,
        etag: null,
        crc32c: null,
        md5Hash: null,
        verifiedAt: new Date().toISOString(),
        error: 'GCS não configurado.',
      };
    }

    const file = this.storage.bucket(this.bucketName).file(params.objectKey);
    const [exists] = await file.exists();
    if (!exists) {
      return {
        persisted: false,
        objectKey: params.objectKey,
        sizeBytes: 0,
        contentType: null,
        etag: null,
        crc32c: null,
        md5Hash: null,
        verifiedAt: new Date().toISOString(),
        error: 'Objeto não encontrado no bucket GCS após o envio.',
      };
    }

    const [meta] = await file.getMetadata();
    const actualSize = Number(meta.size ?? 0);
    if (
      typeof params.expectedSizeBytes === 'number' &&
      actualSize !== params.expectedSizeBytes
    ) {
      return {
        persisted: false,
        objectKey: params.objectKey,
        sizeBytes: actualSize,
        contentType: meta.contentType ?? null,
        etag: meta.etag ?? null,
        crc32c: meta.crc32c ?? null,
        md5Hash: meta.md5Hash ?? null,
        verifiedAt: new Date().toISOString(),
        error: `Tamanho divergente no GCS (esperado ${params.expectedSizeBytes} bytes, encontrado ${actualSize} bytes).`,
      };
    }

    return {
      persisted: true,
      objectKey: params.objectKey,
      sizeBytes: actualSize,
      contentType: meta.contentType ?? null,
      etag: meta.etag ?? null,
      crc32c: meta.crc32c ?? null,
      md5Hash: meta.md5Hash ?? null,
      verifiedAt: new Date().toISOString(),
    };
  }

  async readObjectRange(params: {
    objectKey: string;
    start: number;
    endExclusive: number;
  }): Promise<Uint8Array> {
    if (!this.storage || !this.bucketName) {
      throw new Error('GCS_NOT_CONFIGURED: Não é possível ler faixas de bytes sem bucket GCS.');
    }
    if (params.endExclusive <= params.start) {
      return new Uint8Array(0);
    }
    const file = this.storage.bucket(this.bucketName).file(params.objectKey);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const stream = file.createReadStream({
        start: Math.max(0, params.start),
        end: params.endExclusive - 1,
        validation: false,
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve());
    });
    const combined = Buffer.concat(chunks);
    return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
  }

  async storeAttachmentObject(params: {
    objectKey: string;
    data: Uint8Array;
    mimeType: string;
    metadata?: Record<string, string>;
  }): Promise<{ stored: boolean; objectKey: string; sizeBytes: number }> {
    if (!this.storage || !this.bucketName) {
      throw new Error('GCS_NOT_CONFIGURED: Bucket GCS não configurado para armazenar anexos.');
    }
    const file = this.storage.bucket(this.bucketName).file(params.objectKey);
    const buf = Buffer.from(params.data.buffer, params.data.byteOffset, params.data.byteLength);
    await file.save(buf, {
      resumable: buf.byteLength > 8 * 1024 * 1024,
      contentType: params.mimeType,
      metadata: {
        metadata: params.metadata,
      },
    });
    const [exists] = await file.exists();
    if (!exists) {
      throw new Error(`Falha ao confirmar gravação do anexo "${params.objectKey}" no GCS.`);
    }
    return {
      stored: true,
      objectKey: params.objectKey,
      sizeBytes: buf.byteLength,
    };
  }

  async openObjectReadStream(params: {
    objectKey: string;
  }): Promise<{
    stream: NodeJS.ReadableStream;
    sizeBytes: number;
    contentType: string;
  }> {
    if (!this.storage || !this.bucketName) {
      throw new Error('GCS_NOT_CONFIGURED: Bucket GCS não configurado.');
    }
    const file = this.storage.bucket(this.bucketName).file(params.objectKey);
    const [exists] = await file.exists();
    if (!exists) {
      throw new Error('OBJECT_NOT_FOUND');
    }
    const [meta] = await file.getMetadata();
    return {
      stream: file.createReadStream(),
      sizeBytes: Number(meta.size ?? 0),
      contentType: meta.contentType ?? 'application/octet-stream',
    };
  }

  async testConnection(): Promise<StorageConnectionTestResult> {
    if (!this.storage || !this.bucketName) {
      return {
        tested: false,
        ok: false,
        writeOk: false,
        readOk: false,
        integrityOk: false,
        cleanupOk: false,
        error: 'Bucket GCS não configurado (GCS_BUCKET_NAME ausente).',
      };
    }

    const bucket = this.storage.bucket(this.bucketName);

    return executeStorageProbe({
      saveObject: async (objectKey, content, contentType) => {
        await bucket.file(objectKey).save(content, {
          resumable: false,
          contentType,
          metadata: {
            metadata: {
              purpose: 'diagnostic_probe',
            },
          },
        });
      },
      readObject: async (objectKey) => {
        const [contents] = await bucket.file(objectKey).download();
        return contents;
      },
      deleteObject: async (objectKey) => {
        await bucket.file(objectKey).delete({ ignoreNotFound: false });
      },
    });
  }

  computeSha256(buffer: Buffer): string {
    return crypto.createHash('sha256').update(buffer).digest('hex');
  }

  async storeOriginalFile(params: {
    buffer: Buffer;
    originalFilename: string;
    mimeType: string;
    sourceKind: string;
  }): Promise<StoredObjectResult> {
    const sha256Hash = this.computeSha256(params.buffer);
    const sizeBytes = params.buffer.byteLength;

    if (!this.storage || !this.bucketName) {
      return {
        stored: false,
        provider: 'unconfigured',
        objectKey: null,
        sha256Hash,
        sizeBytes,
        message:
          'Google Cloud Storage não configurado (GCS_BUCKET_NAME ausente). O arquivo original não foi armazenado no GCS.',
      };
    }

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const safeName = sanitizeFilename(params.originalFilename);
    const objectKey = `originals/${year}/${month}/${params.sourceKind}/${sha256Hash.slice(0, 16)}_${safeName}`;

    const bucket = this.storage.bucket(this.bucketName);
    const file = bucket.file(objectKey);

    await file.save(params.buffer, {
      resumable: false,
      contentType: params.mimeType,
      metadata: {
        metadata: {
          sha256: sha256Hash,
          sourceKind: params.sourceKind,
          originalFilename: safeName,
        },
      },
    });

    const [exists] = await file.exists();
    if (!exists) {
      throw new Error('Falha ao confirmar persistência do arquivo original no Google Cloud Storage.');
    }

    return {
      stored: true,
      provider: 'gcs',
      objectKey,
      sha256Hash,
      sizeBytes,
    };
  }

  async storeProcessedArtifact(params: {
    buffer: Buffer;
    originalObjectKey: string;
    suffix: string;
    mimeType: string;
  }): Promise<{ stored: boolean; objectKey: string | null }> {
    if (!this.storage || !this.bucketName) {
      return { stored: false, objectKey: null };
    }

    const safeSuffix = params.suffix.replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectKey = params.originalObjectKey.replace(/^originals\//, 'processed/') + `.${safeSuffix}`;

    const bucket = this.storage.bucket(this.bucketName);
    await bucket.file(objectKey).save(params.buffer, {
      resumable: false,
      contentType: params.mimeType,
    });

    return { stored: true, objectKey };
  }
}

let storageInstance: IStorageService | null = null;

export function getStorageService(): IStorageService {
  if (!storageInstance) {
    storageInstance = new GoogleCloudStorageService();
  }
  return storageInstance;
}
