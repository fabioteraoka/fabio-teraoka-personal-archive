import crypto from 'crypto';
import { getServerConfig } from '../config/env.ts';
import { assertFirestoreDocWithinLimit } from '../../shared/backup/firestoreChunking.ts';
import type { BackupOriginSelection, BackupPreAnalysis } from '../../shared/backup/types.ts';
import type { IBackupStorageService, VerifiedGcsObjectResult } from '../storage/StorageService.ts';

export interface PersistedBackupExtractionSummary {
  adapterVersion: string;
  detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
  preAnalysis: BackupPreAnalysis;
  counts: {
    conversations: number;
    messages: number;
    notebooks: number;
    notebookSources: number;
    notebookArtifacts: number;
    documents: number;
    attachments: number;
  };
  securityIgnoredFiles: Array<{ path: string; reason: string }>;
  unrecognizedFiles: string[];
  skippedFiles: string[];
  warnings: string[];
  errors: Array<{ itemKey: string; message: string }>;
  extractedAt: string;
  extractedObjectKey: string;
  extractedSha256: string;
  extractedByteSize: number;
}

export interface PersistedBackupSessionRecord {
  id: string;
  ownerUid: string;
  originalFilename: string;
  mimeType: string;
  expectedSizeBytes: number;
  zipSha256: string;
  originSelection: BackupOriginSelection;
  objectKey: string;
  uploadUriEncrypted: string;
  uploadUriSha256: string;
  committedBytes: number;
  completed: boolean;
  verified: boolean;
  uploadSessionExpired: boolean;
  verifiedObject: VerifiedGcsObjectResult | null;
  extractedSummary: PersistedBackupExtractionSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface IBackupSessionStore {
  createSession(
    session: PersistedBackupSessionRecord,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord>;
  getSession(
    sessionId: string,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord | null>;
  updateSession(
    session: PersistedBackupSessionRecord,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord>;
}

// ============================================================================
// Cifra autenticada AES-256-GCM para uploadUri (nunca gravada em texto puro)
// ============================================================================

export function buildUploadUriAad(sessionId: string, ownerUid: string, objectKey: string): Buffer {
  return Buffer.from(`backup_session_v1:${sessionId}:${ownerUid}:${objectKey}`, 'utf8');
}

export function encryptUploadUri(
  uploadUri: string,
  key: Buffer,
  aad: Buffer
): { encrypted: string; sha256: string } {
  if (key.byteLength !== 32) {
    throw new Error('Chave AES-256-GCM inválida para proteção da URI de upload.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(uploadUri, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encrypted = `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
  const sha256 = crypto.createHash('sha256').update(uploadUri, 'utf8').digest('hex');
  return { encrypted, sha256 };
}

export function decryptUploadUri(
  encrypted: string,
  key: Buffer,
  aad: Buffer,
  expectedSha256?: string
): string {
  if (key.byteLength !== 32) {
    throw new Error('Chave AES-256-GCM inválida para leitura da URI de upload.');
  }
  const parts = encrypted.split(':');
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('Formato inválido de URI de upload criptografada.');
  }
  const iv = Buffer.from(parts[2], 'base64url');
  const tag = Buffer.from(parts[3], 'base64url');
  const ciphertext = Buffer.from(parts[4], 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');

  if (expectedSha256) {
    const actualSha = crypto.createHash('sha256').update(plain, 'utf8').digest('hex');
    if (actualSha !== expectedSha256) {
      throw new Error('Divergência de integridade SHA-256 ao decifrar URI de upload.');
    }
  }
  return plain;
}

export async function resolveSessionWrappingKey(
  storage: IBackupStorageService,
  configuredSecret?: string | null
): Promise<Buffer> {
  const secret = configuredSecret !== undefined ? configuredSecret : getServerConfig().backupSessionSecret;
  if (secret && secret.trim().length > 0) {
    return crypto.createHash('sha256').update(secret.trim(), 'utf8').digest();
  }
  if (typeof storage.getOrCreateSessionWrappingKey === 'function') {
    return storage.getOrCreateSessionWrappingKey();
  }
  throw new Error(
    'BACKUP_SESSION_SECRET ausente e armazenamento não fornece chave de encapsulamento persistente.'
  );
}

// ============================================================================
// Serialização / Desserialização para Firestore REST API v1
// ============================================================================

export type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

export function encodeFirestoreValue(value: unknown): FirestoreRestValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => encodeFirestoreValue(item)),
      },
    };
  }
  if (typeof value === 'object') {
    return {
      mapValue: {
        fields: encodeFirestoreFields(value as Record<string, unknown>),
      },
    };
  }
  return { stringValue: String(value) };
}

export function encodeFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = encodeFirestoreValue(v);
  }
  return fields;
}

export function decodeFirestoreValue(raw: FirestoreRestValue | undefined): unknown {
  if (!raw || typeof raw !== 'object') return null;
  if ('nullValue' in raw) return null;
  if ('booleanValue' in raw) return Boolean(raw.booleanValue);
  if ('integerValue' in raw) {
    const parsed = Number(raw.integerValue);
    return Number.isSafeInteger(parsed) ? parsed : Number(raw.integerValue);
  }
  if ('doubleValue' in raw) return Number(raw.doubleValue);
  if ('timestampValue' in raw) return raw.timestampValue;
  if ('stringValue' in raw) return raw.stringValue;
  if ('arrayValue' in raw) {
    const values = raw.arrayValue?.values ?? [];
    return values.map((v) => decodeFirestoreValue(v));
  }
  if ('mapValue' in raw) {
    return decodeFirestoreFields(raw.mapValue?.fields ?? {});
  }
  return null;
}

export function decodeFirestoreFields(
  fields: Record<string, FirestoreRestValue> | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

const SESSION_COLLECTION = 'backup_import_sessions';

function boundSummaryForFirestore(
  summary: PersistedBackupExtractionSummary | null
): PersistedBackupExtractionSummary | null {
  if (!summary) return null;
  const boundedPreAnalysis: BackupPreAnalysis = {
    ...summary.preAnalysis,
    detectionReasons: summary.preAnalysis.detectionReasons.slice(0, 20),
    compatibilityNotes: summary.preAnalysis.compatibilityNotes.slice(0, 20),
    securityIgnoredFiles: summary.preAnalysis.securityIgnoredFiles.slice(0, 100),
    unrecognizedFiles: summary.preAnalysis.unrecognizedFiles.slice(0, 200),
    warnings: summary.preAnalysis.warnings.slice(0, 100),
  };
  return {
    ...summary,
    preAnalysis: boundedPreAnalysis,
    securityIgnoredFiles: summary.securityIgnoredFiles.slice(0, 100),
    unrecognizedFiles: summary.unrecognizedFiles.slice(0, 200),
    skippedFiles: summary.skippedFiles.slice(0, 200),
    warnings: summary.warnings.slice(0, 100),
    errors: summary.errors.slice(0, 100),
  };
}

function toPersistedRecord(raw: Record<string, unknown>, fallbackId: string): PersistedBackupSessionRecord {
  return {
    id: String(raw.id ?? fallbackId),
    ownerUid: String(raw.ownerUid ?? ''),
    originalFilename: String(raw.originalFilename ?? 'backup.zip'),
    mimeType: String(raw.mimeType ?? 'application/zip'),
    expectedSizeBytes: Number(raw.expectedSizeBytes ?? 0),
    zipSha256: String(raw.zipSha256 ?? ''),
    originSelection: (raw.originSelection as BackupOriginSelection) ?? 'auto',
    objectKey: String(raw.objectKey ?? ''),
    uploadUriEncrypted: String(raw.uploadUriEncrypted ?? ''),
    uploadUriSha256: String(raw.uploadUriSha256 ?? ''),
    committedBytes: Number(raw.committedBytes ?? 0),
    completed: Boolean(raw.completed),
    verified: Boolean(raw.verified),
    uploadSessionExpired: Boolean(raw.uploadSessionExpired),
    verifiedObject: (raw.verifiedObject as VerifiedGcsObjectResult | null) ?? null,
    extractedSummary: (raw.extractedSummary as PersistedBackupExtractionSummary | null) ?? null,
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
  };
}

// ============================================================================
// Implementação Firestore REST API usando ID Token verificado do proprietário
// ============================================================================

export class FirestoreRestBackupSessionStore implements IBackupSessionStore {
  private readonly getConfig: () => { projectId: string; databaseId: string };
  private readonly fetchImpl: typeof fetch;

  constructor(options?: {
    projectId?: string;
    databaseId?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.getConfig = () => {
      const cfg = getServerConfig();
      const projectId = options?.projectId ?? cfg.firebaseProjectId;
      const databaseId = options?.databaseId ?? cfg.firestoreDatabaseId ?? '(default)';
      if (!projectId) {
        throw new Error('FIREBASE_PROJECT_ID não configurado para persistência de sessões.');
      }
      return { projectId, databaseId };
    };
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private getDocResourcePath(sessionId: string): { baseUrl: string; docName: string } {
    const { projectId, databaseId } = this.getConfig();
    const dbName = `projects/${projectId}/databases/${encodeURIComponent(databaseId)}`;
    const baseUrl = `https://firestore.googleapis.com/v1/${dbName}/documents`;
    const docName = `projects/${projectId}/databases/${databaseId}/documents/${SESSION_COLLECTION}/${sessionId}`;
    return { baseUrl, docName };
  }

  async createSession(
    session: PersistedBackupSessionRecord,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord> {
    if (!callerIdToken) {
      throw new Error('ID Token Google ausente para criar sessão de upload no Firestore.');
    }

    const boundedSummary = boundSummaryForFirestore(session.extractedSummary);
    const bodyPayload: Record<string, unknown> = {
      id: session.id,
      ownerUid: session.ownerUid,
      originalFilename: session.originalFilename,
      mimeType: session.mimeType,
      expectedSizeBytes: session.expectedSizeBytes,
      zipSha256: session.zipSha256,
      originSelection: session.originSelection,
      objectKey: session.objectKey,
      uploadUriEncrypted: session.uploadUriEncrypted,
      uploadUriSha256: session.uploadUriSha256,
      committedBytes: session.committedBytes,
      completed: session.completed,
      verified: session.verified,
      uploadSessionExpired: session.uploadSessionExpired,
      verifiedObject: session.verifiedObject,
      extractedSummary: boundedSummary,
    };

    assertFirestoreDocWithinLimit(bodyPayload, `${SESSION_COLLECTION}/${session.id}`);

    const { projectId, databaseId } = this.getConfig();
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(databaseId)}/documents:commit`;
    const { docName } = this.getDocResourcePath(session.id);

    const res = await this.fetchImpl(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${callerIdToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            currentDocument: { exists: false },
            update: {
              name: docName,
              fields: encodeFirestoreFields(bodyPayload),
            },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `Falha ao persistir sessão de upload no Firestore (HTTP ${res.status}): ${detail.slice(0, 260)}`
      );
    }

    const commitJson = (await res.json()) as {
      commitTime?: string;
      writeResults?: Array<{ updateTime?: string }>;
    };
    const ts = commitJson.writeResults?.[0]?.updateTime ?? commitJson.commitTime ?? session.createdAt;
    return {
      ...session,
      extractedSummary: boundedSummary,
      createdAt: ts,
      updatedAt: ts,
    };
  }

  async getSession(
    sessionId: string,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord | null> {
    if (!callerIdToken) {
      throw new Error('ID Token Google ausente para consultar sessão de upload no Firestore.');
    }

    const { baseUrl } = this.getDocResourcePath(sessionId);
    const url = `${baseUrl}/${SESSION_COLLECTION}/${encodeURIComponent(sessionId)}`;
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${callerIdToken}`,
      },
    });

    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `Falha ao ler sessão de upload no Firestore (HTTP ${res.status}): ${detail.slice(0, 260)}`
      );
    }

    const docJson = (await res.json()) as {
      fields?: Record<string, FirestoreRestValue>;
      createTime?: string;
      updateTime?: string;
    };
    const decoded = decodeFirestoreFields(docJson.fields);
    if (docJson.createTime && !decoded.createdAt) decoded.createdAt = docJson.createTime;
    if (docJson.updateTime && !decoded.updatedAt) decoded.updatedAt = docJson.updateTime;
    return toPersistedRecord(decoded, sessionId);
  }

  async updateSession(
    session: PersistedBackupSessionRecord,
    callerIdToken: string
  ): Promise<PersistedBackupSessionRecord> {
    if (!callerIdToken) {
      throw new Error('ID Token Google ausente para atualizar sessão de upload no Firestore.');
    }

    const boundedSummary = boundSummaryForFirestore(session.extractedSummary);
    const bodyPayload: Record<string, unknown> = {
      id: session.id,
      ownerUid: session.ownerUid,
      originalFilename: session.originalFilename,
      mimeType: session.mimeType,
      expectedSizeBytes: session.expectedSizeBytes,
      zipSha256: session.zipSha256,
      originSelection: session.originSelection,
      objectKey: session.objectKey,
      uploadUriEncrypted: session.uploadUriEncrypted,
      uploadUriSha256: session.uploadUriSha256,
      committedBytes: session.committedBytes,
      completed: session.completed,
      verified: session.verified,
      uploadSessionExpired: session.uploadSessionExpired,
      verifiedObject: session.verifiedObject,
      extractedSummary: boundedSummary,
    };

    assertFirestoreDocWithinLimit(bodyPayload, `${SESSION_COLLECTION}/${session.id}`);

    const fields = encodeFirestoreFields(bodyPayload);
    fields.createdAt = { timestampValue: session.createdAt };

    const { projectId, databaseId } = this.getConfig();
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${encodeURIComponent(databaseId)}/documents:commit`;
    const { docName } = this.getDocResourcePath(session.id);

    const res = await this.fetchImpl(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${callerIdToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            currentDocument: { exists: true },
            update: {
              name: docName,
              fields,
            },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(
        `Falha ao atualizar sessão de upload no Firestore (HTTP ${res.status}): ${detail.slice(0, 260)}`
      );
    }

    const commitJson = (await res.json()) as {
      commitTime?: string;
      writeResults?: Array<{ updateTime?: string }>;
    };
    const updatedTs = commitJson.writeResults?.[0]?.updateTime ?? commitJson.commitTime ?? new Date().toISOString();
    return {
      ...session,
      extractedSummary: boundedSummary,
      updatedAt: updatedTs,
    };
  }
}

// ============================================================================
// Implementação em memória com serialização JSON (exclusiva para testes)
// ============================================================================

export class InMemoryBackupSessionStore implements IBackupSessionStore {
  readonly docs = new Map<string, string>();

  async createSession(
    session: PersistedBackupSessionRecord,
    _callerIdToken: string
  ): Promise<PersistedBackupSessionRecord> {
    if (this.docs.has(session.id)) {
      throw new Error(`Sessão "${session.id}" já existe.`);
    }
    const copy = structuredClone(session);
    this.docs.set(session.id, JSON.stringify(copy));
    return copy;
  }

  async getSession(
    sessionId: string,
    _callerIdToken: string
  ): Promise<PersistedBackupSessionRecord | null> {
    const raw = this.docs.get(sessionId);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedBackupSessionRecord;
  }

  async updateSession(
    session: PersistedBackupSessionRecord,
    _callerIdToken: string
  ): Promise<PersistedBackupSessionRecord> {
    if (!this.docs.has(session.id)) {
      throw new Error(`Sessão "${session.id}" não encontrada.`);
    }
    const copy: PersistedBackupSessionRecord = {
      ...structuredClone(session),
      updatedAt: new Date().toISOString(),
    };
    this.docs.set(session.id, JSON.stringify(copy));
    return copy;
  }
}
