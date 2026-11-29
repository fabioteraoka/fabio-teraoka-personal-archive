import type { OriginType, PrivacyLevel, ValidationStatus } from '../../types/archive.ts';

export type BackupPlatform =
  | 'chatgpt'
  | 'grok'
  | 'google_takeout'
  | 'gemini'
  | 'notebooklm'
  | 'claude'
  | 'unknown';

export type BackupOriginSelection =
  | 'auto'
  | 'chatgpt'
  | 'grok'
  | 'google_takeout'
  | 'claude';

export type BackupBatchStatus =
  | 'analyzing'
  | 'ready_to_confirm'
  | 'uploading'
  | 'awaiting_gcs_verification'
  | 'processing'
  | 'paused'
  | 'completed'
  | 'completed_with_warnings'
  | 'blocked_gcs_unconfigured'
  | 'failed';

export interface BackupZipLimits {
  maxCompressedBytes: number;
  maxUncompressedBytes: number;
  maxEntryCount: number;
  maxEntryBytes: number;
  maxExpansionRatio: number;
  minRatioCheckBytes: number;
  maxTextChunkBytes: number;
}

export const DEFAULT_BACKUP_ZIP_LIMITS: BackupZipLimits = {
  maxCompressedBytes: 2 * 1024 * 1024 * 1024, // 2 GiB
  maxUncompressedBytes: 6 * 1024 * 1024 * 1024, // 6 GiB
  maxEntryCount: 30000,
  maxEntryBytes: 512 * 1024 * 1024, // 512 MiB
  maxExpansionRatio: 120,
  minRatioCheckBytes: 2 * 1024 * 1024, // 2 MiB
  maxTextChunkBytes: 180000, // ~180 KB per Firestore doc chunk (bem abaixo de 1 MiB)
};

export interface ZipEntryMeta {
  path: string;
  rawPath: string;
  compressionMethod: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isEncrypted: boolean;
}

export interface BackupPreAnalysis {
  zipFilename: string;
  zipSizeBytes: number;
  zipSha256: string;
  totalEntries: number;
  totalUncompressedBytes: number;
  detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude' | 'inconclusive';
  detectedPlatforms: BackupPlatform[];
  confidence: 'high' | 'medium' | 'low';
  detectionReasons: string[];
  compatibleForAutoImport: boolean;
  compatibilityNotes: string[];
  estimatedCounts: {
    conversations: number;
    messages: number;
    notebooks: number;
    notebookSources: number;
    notebookArtifacts: number;
    attachments: number;
    documents: number;
  };
  securityIgnoredFiles: Array<{ path: string; reason: string }>;
  unrecognizedFiles: string[];
  warnings: string[];
}

export interface NormalizedAttachmentRef {
  externalId: string;
  zipEntryPath: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  sha256Hash: string | null;
  storageObjectKey: string | null;
  sourcePlatform: BackupPlatform;
  metadata?: Record<string, unknown>;
}

export interface NormalizedMessage {
  externalMessageId: string;
  parentMessageId: string | null;
  childrenIds: string[];
  branchId: string | null;
  siblingIndex: number;
  isActiveBranch: boolean;
  sequenceOrder: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  rawSender: string | null;
  authorName: string | null;
  modelName: string | null;
  content: string;
  messageTimestamp: string | null;
  originType: OriginType;
  attachments: NormalizedAttachmentRef[];
  rawMetadata?: Record<string, unknown>;
}

export interface NormalizedConversation {
  externalConversationId: string;
  sourcePlatform: 'chatgpt' | 'grok' | 'gemini';
  title: string;
  summary: string | null;
  description: string | null;
  modelName: string | null;
  currentNodeId: string | null;
  conversationStartedAt: string | null;
  conversationUpdatedAt: string | null;
  originType: OriginType;
  validationStatus: ValidationStatus;
  privacyLevel: PrivacyLevel;
  attachments: NormalizedAttachmentRef[];
  messages: NormalizedMessage[];
  rawMetadata: Record<string, unknown>;
}

export interface NormalizedNotebookSource {
  externalSourceId: string;
  title: string;
  sourceType: 'pdf' | 'pptx' | 'html' | 'json' | 'text' | 'markdown' | 'url' | 'audio' | 'binary' | 'other';
  zipEntryPath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  sha256Hash: string | null;
  storageObjectKey: string | null;
  extractedText: string | null;
  limitationNote: string | null;
  rawMetadata: Record<string, unknown>;
}

export interface NormalizedNotebookArtifact {
  externalArtifactId: string;
  title: string;
  artifactType: string;
  zipEntryPath: string | null;
  mimeType: string | null;
  contentText: string | null;
  storageObjectKey: string | null;
  originType: OriginType;
  validationStatus: ValidationStatus;
  createdAtIso: string | null;
  rawMetadata: Record<string, unknown>;
}

export interface NormalizedNotebook {
  externalNotebookId: string;
  sourcePlatform: 'notebooklm';
  title: string;
  description: string | null;
  folderPath: string;
  originType: OriginType;
  validationStatus: ValidationStatus;
  privacyLevel: PrivacyLevel;
  sources: NormalizedNotebookSource[];
  artifacts: NormalizedNotebookArtifact[];
  createdAtIso: string | null;
  updatedAtIso: string | null;
  rawMetadata: Record<string, unknown>;
}

export interface NormalizedArchiveDocument {
  externalDocId: string;
  sourcePlatform: BackupPlatform;
  title: string;
  documentType: string;
  zipEntryPath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  sha256Hash: string | null;
  storageObjectKey: string | null;
  originalContent: string | null;
  summary: string | null;
  documentDate: string | null;
  originType: OriginType;
  validationStatus: ValidationStatus;
  privacyLevel: PrivacyLevel;
  limitationNote: string | null;
}

export interface BackupImportReport {
  importerVersion: string;
  startedAt: string;
  finishedAt: string | null;
  fileReceived: {
    filename: string;
    sizeBytes: number;
    mimeType: string;
    sha256Hash: string;
  };
  filePreserved: {
    preserved: boolean;
    provider: 'gcs' | 'unconfigured';
    storageObjectKey: string | null;
    verifiedAt: string | null;
    blocker: string | null;
  };
  counts: {
    analyzedEntries: number;
    conversationsImported: number;
    messagesImported: number;
    notebooksImported: number;
    notebookSourcesImported: number;
    notebookArtifactsImported: number;
    documentsImported: number;
    attachmentsPreserved: number;
    skippedCount: number;
    securityIgnoredCount: number;
    duplicateCount: number;
    failedCount: number;
  };
  securityIgnoredFiles: Array<{ path: string; reason: string }>;
  unrecognizedFiles: string[];
  warnings: string[];
  errors: Array<{ itemKey: string; message: string }>;
}
