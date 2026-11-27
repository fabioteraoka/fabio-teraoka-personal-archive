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
  latencyMs?: number;
  error?: string;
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
        error: 'Bucket GCS não configurado (GCS_BUCKET_NAME ausente).',
      };
    }

    const startedAt = Date.now();
    try {
      const bucket = this.storage.bucket(this.bucketName);
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Tempo limite excedido ao consultar o bucket GCS.')), 5000);
      });
      const [exists] = await Promise.race([bucket.exists(), timeoutPromise]);
      const latencyMs = Date.now() - startedAt;

      if (!exists) {
        return {
          tested: true,
          ok: false,
          latencyMs,
          error: 'O bucket configurado não foi encontrado ou não está acessível pelas credenciais atuais.',
        };
      }

      return {
        tested: true,
        ok: true,
        latencyMs,
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Falha desconhecida ao acessar o GCS.';
      const safeMessage = rawMessage.includes('Could not load the default credentials')
        ? 'Credenciais GCP ausentes (Application Default Credentials / GOOGLE_APPLICATION_CREDENTIALS).'
        : rawMessage.slice(0, 180);

      return {
        tested: true,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: safeMessage,
      };
    }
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
          'Google Cloud Storage não configurado (GCS_BUCKET_NAME ausente). Apenas os metadados e o hash SHA-256 foram validados.',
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
