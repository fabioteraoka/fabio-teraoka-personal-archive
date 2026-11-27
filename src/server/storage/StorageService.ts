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

export interface IStorageService {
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

  constructor() {
    const config = getServerConfig();
    this.bucketName = config.gcsBucketName;
    this.maxUploadSizeMb = config.maxUploadSizeMb;

    if (this.bucketName) {
      this.storage = new Storage();
    }
  }

  getStatus(): StorageStatus {
    return {
      driver: 'gcs',
      configured: Boolean(this.bucketName && this.storage),
      bucketNameConfigured: Boolean(this.bucketName),
      maxUploadSizeMb: this.maxUploadSizeMb,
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
