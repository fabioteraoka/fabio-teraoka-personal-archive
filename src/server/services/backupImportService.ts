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
import {
  streamZipEntryBytes,
  type RandomAccessSource,
} from '../../shared/backup/zipReader.ts';
import { detectSensitiveSecurityFile, ZipSecurityError } from '../../shared/backup/zipSecurity.ts';
import { getServerConfig } from '../config/env.ts';
import {
  getStorageService,
  ResumableUploadExpiredError,
  type BackupStorageReadiness,
  type IBackupStorageService,
  type VerifiedGcsObjectResult,
} from '../storage/StorageService.ts';
import {
  buildUploadUriAad,
  decryptUploadUri,
  encryptUploadUri,
  FirestoreRestBackupSessionStore,
  resolveSessionWrappingKey,
  type IBackupSessionStore,
  type PersistedBackupExtractionSummary,
  type PersistedBackupSessionRecord,
} from './backupSessionStore.ts';

export type BackupUploadSessionRecord = PersistedBackupSessionRecord;
export type BackupExtractionSummary = PersistedBackupExtractionSummary;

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

function assertValidSessionId(sessionId: string): void {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) {
    throw new BackupImportError('INVALID_SESSION_ID', 'Identificador de sessão inválido.', 400);
  }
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
  sessionStore?: IBackupSessionStore;
  sessionSecret?: string | null;
  getLimits?: () => BackupZipLimits;
}

const MAX_LRU_EXTRACTED_CACHE = 2;

export class BackupImportService {
  private readonly getStorage: () => IBackupStorageService;
  private readonly sessionStore: IBackupSessionStore;
  private readonly configuredSecret?: string | null;
  private readonly getLimits: () => BackupZipLimits;
  private readonly extractedLruCache = new Map<string, BackupExtractionResult>();

  constructor(deps: BackupImportServiceDependencies = {}) {
    this.getStorage = () => deps.storage ?? getStorageService();
    this.sessionStore = deps.sessionStore ?? new FirestoreRestBackupSessionStore();
    this.configuredSecret = deps.sessionSecret;
    this.getLimits =
      deps.getLimits ??
      (() => {
        const cfg = getServerConfig();
        return cfg.zipLimits ?? DEFAULT_BACKUP_ZIP_LIMITS;
      });
  }

  private setLruCache(cacheKey: string, result: BackupExtractionResult): void {
    if (this.extractedLruCache.has(cacheKey)) {
      this.extractedLruCache.delete(cacheKey);
    }
    this.extractedLruCache.set(cacheKey, result);
    while (this.extractedLruCache.size > MAX_LRU_EXTRACTED_CACHE) {
      const oldestKey = this.extractedLruCache.keys().next().value;
      if (oldestKey) {
        this.extractedLruCache.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  private async getSessionUploadUri(session: BackupUploadSessionRecord): Promise<string> {
    const storage = this.getStorage();
    const key = await resolveSessionWrappingKey(storage, this.configuredSecret);
    return decryptUploadUri(
      session.uploadUriEncrypted,
      key,
      buildUploadUriAad(session.id, session.ownerUid, session.objectKey),
      session.uploadUriSha256
    );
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
    callerIdToken?: string;
  }): Promise<BackupUploadSessionRecord> {
    const callerIdToken = params.callerIdToken ?? '';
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
    const sessionId = crypto.randomUUID();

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

    const wrappingKey = await resolveSessionWrappingKey(storage, this.configuredSecret);
    const { encrypted, sha256 } = encryptUploadUri(
      sessionRes.uploadUri,
      wrappingKey,
      buildUploadUriAad(sessionId, params.ownerUid, sessionRes.objectKey)
    );

    const record: BackupUploadSessionRecord = {
      id: sessionId,
      ownerUid: params.ownerUid,
      originalFilename: safeName,
      mimeType: params.mimeType || 'application/zip',
      expectedSizeBytes: params.expectedSizeBytes,
      zipSha256: shaLower,
      originSelection: params.originSelection,
      objectKey: sessionRes.objectKey,
      uploadUriEncrypted: encrypted,
      uploadUriSha256: sha256,
      committedBytes: 0,
      completed: false,
      verified: false,
      uploadSessionExpired: false,
      verifiedObject: null,
      extractedSummary: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    return this.sessionStore.createSession(record, callerIdToken);
  }

  async getOwnedSession(
    sessionId: string,
    ownerUid: string,
    callerIdToken = ''
  ): Promise<BackupUploadSessionRecord> {
    assertValidSessionId(sessionId);
    const session = await this.sessionStore.getSession(sessionId, callerIdToken);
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
    ownerUid: string,
    callerIdToken = ''
  ): Promise<BackupUploadSessionRecord> {
    let session = await this.getOwnedSession(sessionId, ownerUid, callerIdToken);
    if (!session.completed) {
      const storage = this.getStorage();
      try {
        const uploadUri = await this.getSessionUploadUri(session);
        const status = await storage.queryResumableUploadOffset({
          uploadUri,
          totalBytes: session.expectedSizeBytes,
        });
        if (
          status.committedBytes !== session.committedBytes ||
          status.completed !== session.completed ||
          session.uploadSessionExpired
        ) {
          session = await this.sessionStore.updateSession(
            {
              ...session,
              committedBytes: Math.max(session.committedBytes, status.committedBytes),
              completed: session.completed || status.completed,
              uploadSessionExpired: false,
            },
            callerIdToken
          );
        }
      } catch (err) {
        if (err instanceof ResumableUploadExpiredError) {
          const verifiedObj = await storage
            .verifyPersistedObject({
              objectKey: session.objectKey,
              expectedSizeBytes: session.expectedSizeBytes,
            })
            .catch(() => null);

          if (verifiedObj?.persisted) {
            session = await this.sessionStore.updateSession(
              {
                ...session,
                completed: true,
                committedBytes: verifiedObj.sizeBytes,
                verified: true,
                verifiedObject: verifiedObj,
                uploadSessionExpired: false,
              },
              callerIdToken
            );
          } else if (!session.uploadSessionExpired) {
            session = await this.sessionStore.updateSession(
              {
                ...session,
                uploadSessionExpired: true,
              },
              callerIdToken
            );
          }
        }
        // Para falhas transitórias de consulta de offset, preserva último estado persistido no Firestore
      }
    }
    return session;
  }

  async rotateUploadSession(
    sessionId: string,
    ownerUid: string,
    callerIdToken = ''
  ): Promise<BackupUploadSessionRecord> {
    const session = await this.getOwnedSession(sessionId, ownerUid, callerIdToken);
    if (session.verified && session.verifiedObject?.persisted) {
      return session;
    }

    const storage = this.getStorage();
    const verifiedExisting = await storage
      .verifyPersistedObject({
        objectKey: session.objectKey,
        expectedSizeBytes: session.expectedSizeBytes,
      })
      .catch(() => null);

    if (verifiedExisting?.persisted) {
      return this.sessionStore.updateSession(
        {
          ...session,
          completed: true,
          committedBytes: verifiedExisting.sizeBytes,
          verified: true,
          verifiedObject: verifiedExisting,
          uploadSessionExpired: false,
        },
        callerIdToken
      );
    }

    const sessionRes = await storage.createResumableUploadSession({
      objectKey: session.objectKey,
      contentType: session.mimeType || 'application/zip',
      expectedSizeBytes: session.expectedSizeBytes,
      metadata: {
        zipSha256: session.zipSha256,
        originSelection: session.originSelection,
        originalFilename: session.originalFilename,
        ownerUid: session.ownerUid,
      },
    });

    const wrappingKey = await resolveSessionWrappingKey(storage, this.configuredSecret);
    const { encrypted, sha256 } = encryptUploadUri(
      sessionRes.uploadUri,
      wrappingKey,
      buildUploadUriAad(session.id, session.ownerUid, sessionRes.objectKey)
    );

    return this.sessionStore.updateSession(
      {
        ...session,
        objectKey: sessionRes.objectKey,
        uploadUriEncrypted: encrypted,
        uploadUriSha256: sha256,
        committedBytes: 0,
        completed: false,
        verified: false,
        uploadSessionExpired: false,
        verifiedObject: null,
      },
      callerIdToken
    );
  }

  async uploadChunk(params: {
    sessionId: string;
    ownerUid: string;
    startByte: number;
    endByteInclusive: number;
    totalBytes: number;
    chunk: Uint8Array;
    callerIdToken?: string;
  }): Promise<{ committedBytes: number; completed: boolean; statusCode: number }> {
    const callerIdToken = params.callerIdToken ?? '';
    const session = await this.getOwnedSession(params.sessionId, params.ownerUid, callerIdToken);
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
    const uploadUri = await this.getSessionUploadUri(session);

    let res: { committedBytes: number; completed: boolean; statusCode: number };
    try {
      res = await storage.uploadResumableChunk({
        uploadUri,
        startByte: params.startByte,
        endByteInclusive: params.endByteInclusive,
        totalBytes: params.totalBytes,
        chunk: params.chunk,
      });
    } catch (err) {
      if (err instanceof ResumableUploadExpiredError) {
        await this.sessionStore
          .updateSession({ ...session, uploadSessionExpired: true }, callerIdToken)
          .catch(() => undefined);
        throw new BackupImportError(
          'UPLOAD_SESSION_EXPIRED',
          'A sessão de upload retomável no GCS expirou. Recrie a URI de upload para continuar este lote.',
          410,
          { uploadSessionExpired: true }
        );
      }
      throw err;
    }

    const nextCommitted = Math.max(session.committedBytes, res.committedBytes);
    const nextCompleted = session.completed || res.completed;
    await this.sessionStore.updateSession(
      {
        ...session,
        committedBytes: nextCommitted,
        completed: nextCompleted,
        uploadSessionExpired: false,
      },
      callerIdToken
    );

    return {
      committedBytes: nextCommitted,
      completed: nextCompleted,
      statusCode: res.statusCode,
    };
  }

  async completeAndVerifyUpload(
    sessionId: string,
    ownerUid: string,
    callerIdToken = ''
  ): Promise<BackupUploadSessionRecord> {
    const session = await this.getOwnedSession(sessionId, ownerUid, callerIdToken);
    const storage = this.getStorage();

    const verifiedObj = await storage.verifyPersistedObject({
      objectKey: session.objectKey,
      expectedSizeBytes: session.expectedSizeBytes,
    });

    if (!verifiedObj.persisted) {
      await this.sessionStore
        .updateSession(
          {
            ...session,
            verified: false,
            verifiedObject: verifiedObj,
          },
          callerIdToken
        )
        .catch(() => undefined);
      throw new BackupImportError(
        'GCS_PERSISTENCE_UNVERIFIED',
        verifiedObj.error ??
          'O arquivo ZIP não pôde ser confirmado no Google Cloud Storage privado.',
        422,
        { verifiedObject: verifiedObj }
      );
    }

    return this.sessionStore.updateSession(
      {
        ...session,
        completed: true,
        committedBytes: verifiedObj.sizeBytes,
        verified: true,
        uploadSessionExpired: false,
        verifiedObject: verifiedObj,
      },
      callerIdToken
    );
  }

  async extractVerifiedBackup(params: {
    sessionId: string;
    ownerUid: string;
    overrideOrigin?: BackupOriginSelection;
    preserveAttachmentsInGcs?: boolean;
    callerIdToken?: string;
  }): Promise<{
    session: BackupUploadSessionRecord;
    adapterVersion: string;
    detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
    preAnalysis: BackupPreAnalysis;
    result: BackupExtractionResult;
  }> {
    const callerIdToken = params.callerIdToken ?? '';
    let session = await this.getOwnedSession(params.sessionId, params.ownerUid, callerIdToken);
    if (!session.verified || !session.verifiedObject?.persisted) {
      session = await this.completeAndVerifyUpload(params.sessionId, params.ownerUid, callerIdToken);
    }

    const storage = this.getStorage();
    const existingSummary = session.extractedSummary;
    if (existingSummary && !params.overrideOrigin) {
      const cacheKey = `${session.id}:${existingSummary.extractedSha256}`;
      const cached = this.extractedLruCache.get(cacheKey);
      if (cached) {
        return {
          session,
          adapterVersion: existingSummary.adapterVersion,
          detectedOrigin: existingSummary.detectedOrigin,
          preAnalysis: existingSummary.preAnalysis,
          result: cached,
        };
      }
      if (typeof storage.readCompressedJsonObject === 'function') {
        try {
          const fromGcs = await storage.readCompressedJsonObject<BackupExtractionResult>({
            objectKey: existingSummary.extractedObjectKey,
            expectedSha256: existingSummary.extractedSha256,
          });
          this.setLruCache(cacheKey, fromGcs);
          return {
            session,
            adapterVersion: existingSummary.adapterVersion,
            detectedOrigin: existingSummary.detectedOrigin,
            preAnalysis: existingSummary.preAnalysis,
            result: fromGcs,
          };
        } catch {
          // Autorecuperação: se artefato comprimido estiver ausente/corrompido no GCS, re-extrai do ZIP original
        }
      }
    }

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

    // Preservar anexos e arquivos binários extraídos no GCS privado via streaming real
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

        const safeAttId = sanitizeSegment(att.externalId, 32);
        const safeAttName = sanitizeSegment(att.filename, 90);
        const attObjectKey = `attachments/backups/${session.zipSha256.slice(0, 16)}/${safeAttId}_${safeAttName}`;

        // Recuperação idempotente de falhas parciais: reaproveita anexo já verificado no GCS
        const existingGcs = await storage
          .verifyPersistedObject({
            objectKey: attObjectKey,
            expectedSizeBytes: entry.uncompressedSize,
          })
          .catch(() => null);

        if (
          existingGcs?.persisted &&
          existingGcs.customMetadata?.sha256 &&
          /^[a-f0-9]{64}$/i.test(existingGcs.customMetadata.sha256)
        ) {
          const info = {
            objectKey: attObjectKey,
            sha256Hash: existingGcs.customMetadata.sha256.toLowerCase(),
            sizeBytes: existingGcs.sizeBytes,
          };
          preservedByZipPath.set(att.zipEntryPath, info);
          att.storageObjectKey = info.objectKey;
          att.sha256Hash = info.sha256Hash;
          att.sizeBytes = info.sizeBytes;
          continue;
        }

        const writer = storage.openAttachmentWriteStream({
          objectKey: attObjectKey,
          mimeType: att.mimeType || 'application/octet-stream',
          metadata: {
            zipSha256: session.zipSha256,
            entryPath: att.zipEntryPath,
            sourcePlatform: att.sourcePlatform,
          },
        });

        try {
          const hasher = crypto.createHash('sha256');
          let streamedBytes = 0;

          await streamZipEntryBytes(
            source,
            entry,
            async (chunk) => {
              hasher.update(chunk);
              streamedBytes += chunk.byteLength;
              await writer.write(chunk);
            },
            limits
          );

          const attSha = hasher.digest('hex');
          const finalized = await writer.finalize({ sha256: attSha });
          const info = {
            objectKey: finalized.objectKey,
            sha256Hash: attSha,
            sizeBytes: streamedBytes,
          };
          preservedByZipPath.set(att.zipEntryPath, info);
          att.storageObjectKey = info.objectKey;
          att.sha256Hash = info.sha256Hash;
          att.sizeBytes = info.sizeBytes;
        } catch (attErr) {
          await writer.abort(attErr).catch(() => undefined);
          if (attErr instanceof ZipSecurityError) {
            throw new BackupImportError(attErr.code, attErr.message, 422);
          }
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

    if (typeof storage.storeCompressedJsonObject !== 'function') {
      throw new BackupImportError(
        'STORAGE_EXTRACTION_PERSIST_UNSUPPORTED',
        'O provedor de armazenamento configurado não suporta persistência comprimida do payload extraído.',
        500
      );
    }

    const extractedObjectKey = `extracted/backups/${session.zipSha256.slice(0, 16)}/${session.id}.json.gz`;
    const persistedJson = await storage.storeCompressedJsonObject({
      objectKey: extractedObjectKey,
      data: extracted.result,
      metadata: {
        sessionId: session.id,
        ownerUid: session.ownerUid,
        zipSha256: session.zipSha256,
        detectedOrigin: analyzed.preAnalysis.detectedOrigin,
      },
    });

    const summary: PersistedBackupExtractionSummary = {
      adapterVersion: extracted.adapterVersion,
      detectedOrigin: analyzed.preAnalysis.detectedOrigin,
      preAnalysis: analyzed.preAnalysis,
      counts: {
        conversations: extracted.result.conversations.length,
        messages: extracted.result.conversations.reduce((s, c) => s + c.messages.length, 0),
        notebooks: extracted.result.notebooks.length,
        notebookSources: extracted.result.notebooks.reduce((s, n) => s + n.sources.length, 0),
        notebookArtifacts: extracted.result.notebooks.reduce((s, n) => s + n.artifacts.length, 0),
        documents: extracted.result.documents.length,
        attachments: extracted.result.attachments.length,
      },
      securityIgnoredFiles: extracted.result.securityIgnoredFiles,
      unrecognizedFiles: extracted.result.unrecognizedFiles,
      skippedFiles: extracted.result.skippedFiles,
      warnings: extracted.result.warnings,
      errors: extracted.result.errors,
      extractedAt: new Date().toISOString(),
      extractedObjectKey: persistedJson.objectKey,
      extractedSha256: persistedJson.sha256,
      extractedByteSize: persistedJson.compressedBytes,
    };

    const updatedSession = await this.sessionStore.updateSession(
      {
        ...session,
        extractedSummary: summary,
      },
      callerIdToken
    );

    this.setLruCache(`${updatedSession.id}:${summary.extractedSha256}`, extracted.result);

    return {
      session: updatedSession,
      adapterVersion: summary.adapterVersion,
      detectedOrigin: summary.detectedOrigin,
      preAnalysis: summary.preAnalysis,
      result: extracted.result,
    };
  }

  async getExtractedItemsSlice(params: {
    sessionId: string;
    ownerUid: string;
    kind: 'conversations' | 'notebooks' | 'documents' | 'attachments';
    offset: number;
    limit: number;
    callerIdToken?: string;
  }): Promise<{
    items: unknown[];
    offset: number;
    limit: number;
    total: number;
    hasMore: boolean;
  }> {
    const callerIdToken = params.callerIdToken ?? '';
    const session = await this.getOwnedSession(params.sessionId, params.ownerUid, callerIdToken);
    if (!session.extractedSummary) {
      throw new BackupImportError(
        'SESSION_NOT_EXTRACTED',
        'A extração desta sessão ainda não foi executada.',
        409
      );
    }

    const summary = session.extractedSummary;
    const cacheKey = `${session.id}:${summary.extractedSha256}`;
    let result = this.extractedLruCache.get(cacheKey);

    if (!result) {
      const storage = this.getStorage();
      let loadedFromGcs: BackupExtractionResult | null = null;
      if (typeof storage.readCompressedJsonObject === 'function') {
        try {
          loadedFromGcs = await storage.readCompressedJsonObject<BackupExtractionResult>({
            objectKey: summary.extractedObjectKey,
            expectedSha256: summary.extractedSha256,
          });
        } catch {
          loadedFromGcs = null;
        }
      }

      if (loadedFromGcs) {
        result = loadedFromGcs;
        this.setLruCache(cacheKey, result);
      } else {
        // Autorecuperação após perda do objeto extraído no GCS usando o ZIP original preservado
        const reExtracted = await this.extractVerifiedBackup({
          sessionId: params.sessionId,
          ownerUid: params.ownerUid,
          overrideOrigin:
            summary.detectedOrigin === 'claude' ? 'claude' : summary.detectedOrigin,
          preserveAttachmentsInGcs: true,
          callerIdToken,
        });
        result = reExtracted.result;
      }
    }

    const list = result[params.kind];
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
