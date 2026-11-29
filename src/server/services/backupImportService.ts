import crypto from 'crypto';
import path from 'path';
import {
  analyzeBackupPackage,
  extractBackupWithAdapter,
} from '../../shared/backup/adapters/index.ts';
import type { BackupExtractionResult } from '../../shared/backup/adapters/types.ts';
import {
  DEFAULT_BACKUP_ZIP_LIMITS,
  type BackupOriginSelection,
  type BackupPreAnalysis,
  type BackupZipLimits,
} from '../../shared/backup/types.ts';
import { readZipEntryBytes, type RandomAccessSource } from '../../shared/backup/zipReader.ts';
import { detectSensitiveSecurityFile, ZipSecurityError } from '../../shared/backup/zipSecurity.ts';
import { getServerConfig } from '../config/env.ts';
import {
  getStorageService,
  type BackupStorageReadiness,
  type IBackupStorageService,
  type VerifiedGcsObjectResult,
} from '../storage/StorageService.ts';

export interface BackupUploadSessionRecord {
  id: string;
  ownerUid: string;
  originalFilename: string;
  mimeType: string;
  expectedSizeBytes: number;
  zipSha256: string;
  originSelection: BackupOriginSelection;
  objectKey: string;
  uploadUri: string;
  committedBytes: number;
  completed: boolean;
  verified: boolean;
  verifiedObject: VerifiedGcsObjectResult | null;
  createdAt: string;
  extracted?: {
    adapterVersion: string;
    detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
    preAnalysis: BackupPreAnalysis;
    result: BackupExtractionResult;
    extractedAt: string;
  };
}

export class BackupImportError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'BackupImportError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function sanitizeSegment(value: string, maxLen = 80): string {
  const base = path.basename(value).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, maxLen) || 'item';
}

export function isValidBackupGcsObjectKey(objectKey: string): boolean {
  if (!objectKey || objectKey.includes('..') || objectKey.startsWith('/')) return false;
  return (
    objectKey.startsWith('originals/backups/') ||
    objectKey.startsWith('attachments/backups/') ||
    objectKey.startsWith('originals/')
  );
}

export function createGcsRandomAccessSource(
  storage: IBackupStorageService,
  objectKey: string,
  sizeBytes: number
): RandomAccessSource {
  return {
    size: sizeBytes,
    async readRange(start: number, endExclusive: number): Promise<Uint8Array> {
      const s = Math.max(0, Math.min(start, sizeBytes));
      const e = Math.max(s, Math.min(endExclusive, sizeBytes));
      return storage.readObjectRange({ objectKey, start: s, endExclusive: e });
    },
  };
}

export interface BackupImportServiceDependencies {
  storage?: IBackupStorageService;
  getLimits?: () => BackupZipLimits;
}

export class BackupImportService {
  private readonly sessions = new Map<string, BackupUploadSessionRecord>();
  private readonly getStorage: () => IBackupStorageService;
  private readonly getLimits: () => BackupZipLimits;

  constructor(deps: BackupImportServiceDependencies = {}) {
    this.getStorage = () => deps.storage ?? getStorageService();
    this.getLimits =
      deps.getLimits ??
      (() => {
        const cfg = getServerConfig();
        return cfg.zipLimits ?? DEFAULT_BACKUP_ZIP_LIMITS;
      });
  }

  async getStorageReadiness(): Promise<BackupStorageReadiness & { maxBackupZipMb: number }> {
    const readiness = await this.getStorage().verifyBackupStorageReady();
    const limits = this.getLimits();
    return {
      ...readiness,
      maxBackupZipMb: Math.round(limits.maxCompressedBytes / (1024 * 1024)),
    };
  }

  async createUploadSession(params: {
    ownerUid: string;
    originalFilename: string;
    mimeType: string;
    expectedSizeBytes: number;
    zipSha256: string;
    originSelection: BackupOriginSelection;
  }): Promise<BackupUploadSessionRecord> {
    const limits = this.getLimits();
    if (!Number.isFinite(params.expectedSizeBytes) || params.expectedSizeBytes <= 22) {
      throw new BackupImportError(
        'INVALID_ZIP_SIZE',
        'O tamanho informado do arquivo ZIP é inválido ou pequeno demais.',
        400
      );
    }
    if (params.expectedSizeBytes > limits.maxCompressedBytes) {
      throw new BackupImportError(
        'ZIP_ARCHIVE_SIZE_EXCEEDED',
        `O arquivo ZIP (${params.expectedSizeBytes} bytes) excede o limite configurado (${limits.maxCompressedBytes} bytes).`,
        413
      );
    }
    if (!/^[a-f0-9]{64}$/i.test(params.zipSha256)) {
      throw new BackupImportError(
        'INVALID_SHA256',
        'Hash SHA-256 inválido. O cliente deve calcular o SHA-256 em streaming antes do envio.',
        400
      );
    }

    const storage = this.getStorage();
    const readiness = await storage.verifyBackupStorageReady();
    if (!readiness.ready) {
      throw new BackupImportError(
        readiness.blockerCode ?? 'GCS_NOT_CONFIGURED',
        readiness.message ??
          'Google Cloud Storage privado não configurado. Não é possível preservar o ZIP original.',
        424,
        { readiness }
      );
    }

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const safeName = sanitizeSegment(params.originalFilename, 100);
    const shaLower = params.zipSha256.toLowerCase();
    const objectKey = `originals/backups/${year}/${month}/${shaLower.slice(0, 16)}_${safeName}`;

    const sessionRes = await storage.createResumableUploadSession({
      objectKey,
      contentType: params.mimeType || 'application/zip',
      expectedSizeBytes: params.expectedSizeBytes,
      metadata: {
        zipSha256: shaLower,
        originSelection: params.originSelection,
        originalFilename: safeName,
        ownerUid: params.ownerUid,
      },
    });

    const record: BackupUploadSessionRecord = {
      id: crypto.randomUUID(),
      ownerUid: params.ownerUid,
      originalFilename: safeName,
      mimeType: params.mimeType || 'application/zip',
      expectedSizeBytes: params.expectedSizeBytes,
      zipSha256: shaLower,
      originSelection: params.originSelection,
      objectKey: sessionRes.objectKey,
      uploadUri: sessionRes.uploadUri,
      committedBytes: 0,
      completed: false,
      verified: false,
      verifiedObject: null,
      createdAt: now.toISOString(),
    };

    this.sessions.set(record.id, record);
    return record;
  }

  getOwnedSession(sessionId: string, ownerUid: string): BackupUploadSessionRecord {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new BackupImportError(
        'SESSION_NOT_FOUND',
        'Sessão de upload de backup não encontrada ou expirada.',
        404
      );
    }
    if (session.ownerUid !== ownerUid) {
      throw new BackupImportError(
        'FORBIDDEN',
        'Esta sessão de upload pertence a outro usuário.',
        403
      );
    }
    return session;
  }

  async refreshSessionProgress(
    sessionId: string,
    ownerUid: string
  ): Promise<BackupUploadSessionRecord> {
    const session = this.getOwnedSession(sessionId, ownerUid);
    if (!session.completed) {
      const storage = this.getStorage();
      try {
        const status = await storage.queryResumableUploadOffset({
          uploadUri: session.uploadUri,
          totalBytes: session.expectedSizeBytes,
        });
        session.committedBytes = status.committedBytes;
        session.completed = status.completed;
      } catch {
        // Mantém committedBytes conhecido localmente caso o endpoint de query ainda não tenha offset
      }
    }
    return session;
  }

  async uploadChunk(params: {
    sessionId: string;
    ownerUid: string;
    startByte: number;
    endByteInclusive: number;
    totalBytes: number;
    chunk: Uint8Array;
  }): Promise<{ committedBytes: number; completed: boolean; statusCode: number }> {
    const session = this.getOwnedSession(params.sessionId, params.ownerUid);
    if (params.totalBytes !== session.expectedSizeBytes) {
      throw new BackupImportError(
        'SIZE_MISMATCH',
        `Tamanho total divergente no chunk (${params.totalBytes} != ${session.expectedSizeBytes}).`,
        400
      );
    }
    if (
      params.startByte < 0 ||
      params.endByteInclusive < params.startByte ||
      params.endByteInclusive >= params.totalBytes
    ) {
      throw new BackupImportError('INVALID_BYTE_RANGE', 'Faixa de bytes inválida no chunk.', 400);
    }

    const expectedChunkLength = params.endByteInclusive - params.startByte + 1;
    if (params.chunk.byteLength !== expectedChunkLength) {
      throw new BackupImportError(
        'CHUNK_LENGTH_MISMATCH',
        `Tamanho do bloco recebido (${params.chunk.byteLength}) difere do cabeçalho Content-Range (${expectedChunkLength}).`,
        400
      );
    }

    const storage = this.getStorage();
    const res = await storage.uploadResumableChunk({
      uploadUri: session.uploadUri,
      startByte: params.startByte,
      endByteInclusive: params.endByteInclusive,
      totalBytes: params.totalBytes,
      chunk: params.chunk,
    });

    session.committedBytes = Math.max(session.committedBytes, res.committedBytes);
    session.completed = session.completed || res.completed;
    return res;
  }

  async completeAndVerifyUpload(
    sessionId: string,
    ownerUid: string
  ): Promise<BackupUploadSessionRecord> {
    const session = this.getOwnedSession(sessionId, ownerUid);
    const storage = this.getStorage();

    const verifiedObj = await storage.verifyPersistedObject({
      objectKey: session.objectKey,
      expectedSizeBytes: session.expectedSizeBytes,
    });

    if (!verifiedObj.persisted) {
      session.verified = false;
      session.verifiedObject = verifiedObj;
      throw new BackupImportError(
        'GCS_PERSISTENCE_UNVERIFIED',
        verifiedObj.error ??
          'O arquivo ZIP não pôde ser confirmado no Google Cloud Storage privado.',
        422,
        { verifiedObject: verifiedObj }
      );
    }

    session.completed = true;
    session.committedBytes = verifiedObj.sizeBytes;
    session.verified = true;
    session.verifiedObject = verifiedObj;
    return session;
  }

  async extractVerifiedBackup(params: {
    sessionId: string;
    ownerUid: string;
    overrideOrigin?: BackupOriginSelection;
    preserveAttachmentsInGcs?: boolean;
  }): Promise<{
    session: BackupUploadSessionRecord;
    adapterVersion: string;
    detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
    preAnalysis: BackupPreAnalysis;
    result: BackupExtractionResult;
  }> {
    const session = this.getOwnedSession(params.sessionId, params.ownerUid);
    if (!session.verified || !session.verifiedObject?.persisted) {
      await this.completeAndVerifyUpload(params.sessionId, params.ownerUid);
    }

    if (session.extracted && !params.overrideOrigin) {
      return {
        session,
        ...session.extracted,
      };
    }

    const storage = this.getStorage();
    const limits = this.getLimits();
    const source = createGcsRandomAccessSource(
      storage,
      session.objectKey,
      session.expectedSizeBytes
    );

    const selectedOrigin = params.overrideOrigin ?? session.originSelection;

    let analyzed: Awaited<ReturnType<typeof analyzeBackupPackage>>;
    try {
      analyzed = await analyzeBackupPackage({
        source,
        zipFilename: session.originalFilename,
        zipSha256: session.zipSha256,
        selectedOrigin,
        limits,
      });
    } catch (err) {
      if (err instanceof ZipSecurityError) {
        throw new BackupImportError(err.code, err.message, 422);
      }
      throw err;
    }

    if (analyzed.preAnalysis.detectedOrigin === 'inconclusive') {
      throw new BackupImportError(
        'ORIGIN_INCONCLUSIVE',
        'A origem do arquivo ZIP é inconclusiva. Selecione manualmente ChatGPT, Grok ou Google Takeout antes de extrair.',
        422,
        { preAnalysis: analyzed.preAnalysis }
      );
    }

    if (analyzed.preAnalysis.detectedOrigin === 'claude') {
      throw new BackupImportError(
        'ADAPTER_NOT_READY',
        'O adaptador para backups do Claude permanece preparado para versão futura e ainda não gera registros automáticos.',
        422,
        { preAnalysis: analyzed.preAnalysis }
      );
    }

    let extracted: Awaited<ReturnType<typeof extractBackupWithAdapter>>;
    try {
      extracted = await extractBackupWithAdapter({
        context: analyzed.context,
        origin: analyzed.preAnalysis.detectedOrigin,
      });
    } catch (err) {
      if (err instanceof ZipSecurityError) {
        throw new BackupImportError(err.code, err.message, 422);
      }
      throw err;
    }

    // Preservar anexos e arquivos binários extraídos no GCS privado
    const preserveBinaries = params.preserveAttachmentsInGcs !== false;
    const preservedByZipPath = new Map<
      string,
      { objectKey: string; sha256Hash: string; sizeBytes: number }
    >();

    if (preserveBinaries) {
      for (const att of extracted.result.attachments) {
        if (!att.zipEntryPath) continue;
        if (detectSensitiveSecurityFile(att.zipEntryPath).blocked) continue;

        const existing = preservedByZipPath.get(att.zipEntryPath);
        if (existing) {
          att.storageObjectKey = existing.objectKey;
          att.sha256Hash = existing.sha256Hash;
          att.sizeBytes = existing.sizeBytes;
          continue;
        }

        const entry = analyzed.context.entryByPath.get(att.zipEntryPath);
        if (!entry) continue;

        try {
          const bytes = await readZipEntryBytes(source, entry, limits);
          const attSha = crypto
            .createHash('sha256')
            .update(bytes)
            .digest('hex');
          const safeAttId = sanitizeSegment(att.externalId, 32);
          const safeAttName = sanitizeSegment(att.filename, 90);
          const attObjectKey = `attachments/backups/${session.zipSha256.slice(0, 16)}/${safeAttId}_${safeAttName}`;

          await storage.storeAttachmentObject({
            objectKey: attObjectKey,
            data: bytes,
            mimeType: att.mimeType || 'application/octet-stream',
            metadata: {
              zipSha256: session.zipSha256,
              entryPath: att.zipEntryPath,
              sha256: attSha,
              sourcePlatform: att.sourcePlatform,
            },
          });

          const info = {
            objectKey: attObjectKey,
            sha256Hash: attSha,
            sizeBytes: bytes.byteLength,
          };
          preservedByZipPath.set(att.zipEntryPath, info);
          att.storageObjectKey = info.objectKey;
          att.sha256Hash = info.sha256Hash;
          att.sizeBytes = info.sizeBytes;
        } catch (attErr) {
          extracted.result.warnings.push(
            `Não foi possível gravar anexo "${att.zipEntryPath}" no GCS: ${attErr instanceof Error ? attErr.message : String(attErr)}`
          );
        }
      }

      // Propagar chaves GCS e hashes SHA-256 para referências internas em conversas, mensagens, cadernos e documentos
      for (const conv of extracted.result.conversations) {
        for (const att of conv.attachments) {
          if (att.zipEntryPath && preservedByZipPath.has(att.zipEntryPath)) {
            const p = preservedByZipPath.get(att.zipEntryPath)!;
            att.storageObjectKey = p.objectKey;
            att.sha256Hash = p.sha256Hash;
            att.sizeBytes = p.sizeBytes;
          }
        }
        for (const msg of conv.messages) {
          for (const att of msg.attachments) {
            if (att.zipEntryPath && preservedByZipPath.has(att.zipEntryPath)) {
              const p = preservedByZipPath.get(att.zipEntryPath)!;
              att.storageObjectKey = p.objectKey;
              att.sha256Hash = p.sha256Hash;
              att.sizeBytes = p.sizeBytes;
            }
          }
        }
      }

      for (const nb of extracted.result.notebooks) {
        for (const src of nb.sources) {
          if (src.zipEntryPath && preservedByZipPath.has(src.zipEntryPath)) {
            const p = preservedByZipPath.get(src.zipEntryPath)!;
            src.storageObjectKey = p.objectKey;
            src.sha256Hash = p.sha256Hash;
            src.fileSizeBytes = p.sizeBytes;
          }
        }
        for (const art of nb.artifacts) {
          if (art.zipEntryPath && preservedByZipPath.has(art.zipEntryPath)) {
            const p = preservedByZipPath.get(art.zipEntryPath)!;
            art.storageObjectKey = p.objectKey;
          }
        }
      }

      for (const doc of extracted.result.documents) {
        if (doc.zipEntryPath && preservedByZipPath.has(doc.zipEntryPath)) {
          const p = preservedByZipPath.get(doc.zipEntryPath)!;
          doc.storageObjectKey = p.objectKey;
          doc.sha256Hash = p.sha256Hash;
          doc.fileSizeBytes = p.sizeBytes;
        }
      }
    }

    session.extracted = {
      adapterVersion: extracted.adapterVersion,
      detectedOrigin: analyzed.preAnalysis.detectedOrigin,
      preAnalysis: analyzed.preAnalysis,
      result: extracted.result,
      extractedAt: new Date().toISOString(),
    };

    return {
      session,
      ...session.extracted,
    };
  }

  getExtractedItemsSlice(params: {
    sessionId: string;
    ownerUid: string;
    kind: 'conversations' | 'notebooks' | 'documents' | 'attachments';
    offset: number;
    limit: number;
  }): {
    items: unknown[];
    offset: number;
    limit: number;
    total: number;
    hasMore: boolean;
  } {
    const session = this.getOwnedSession(params.sessionId, params.ownerUid);
    if (!session.extracted) {
      throw new BackupImportError(
        'SESSION_NOT_EXTRACTED',
        'A extração desta sessão ainda não foi executada.',
        409
      );
    }

    const list = session.extracted.result[params.kind];
    const safeOffset = Math.max(0, params.offset);
    const safeLimit = Math.max(1, Math.min(100, params.limit));
    const slice = list.slice(safeOffset, safeOffset + safeLimit);
    return {
      items: slice,
      offset: safeOffset,
      limit: safeLimit,
      total: list.length,
      hasMore: safeOffset + slice.length < list.length,
    };
  }

  async openPrivateDownloadStream(objectKey: string): Promise<{
    stream: NodeJS.ReadableStream;
    sizeBytes: number;
    contentType: string;
    filename: string;
  }> {
    if (!isValidBackupGcsObjectKey(objectKey)) {
      throw new BackupImportError(
        'INVALID_OBJECT_KEY',
        'Chave de objeto GCS inválida ou fora do prefixo autorizado.',
        400
      );
    }
    const opened = await this.getStorage().openObjectReadStream({ objectKey });
    return {
      ...opened,
      filename: sanitizeSegment(path.basename(objectKey), 120),
    };
  }
}

let defaultBackupImportService: BackupImportService | null = null;

export function getBackupImportService(): BackupImportService {
  if (!defaultBackupImportService) {
    defaultBackupImportService = new BackupImportService();
  }
  return defaultBackupImportService;
}
