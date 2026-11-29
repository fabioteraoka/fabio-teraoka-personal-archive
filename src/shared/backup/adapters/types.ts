import type { RandomAccessSource } from '../zipReader.ts';
import type {
  BackupPreAnalysis,
  BackupZipLimits,
  NormalizedArchiveDocument,
  NormalizedAttachmentRef,
  NormalizedConversation,
  NormalizedNotebook,
  ZipEntryMeta,
} from '../types.ts';

export interface BackupAdapterContext {
  source: RandomAccessSource;
  entries: ZipEntryMeta[];
  entryByPath: Map<string, ZipEntryMeta>;
  limits: BackupZipLimits;
  zipFilename: string;
  zipSha256: string;
  zipSizeBytes: number;
}

export interface BackupExtractionResult {
  conversations: NormalizedConversation[];
  notebooks: NormalizedNotebook[];
  documents: NormalizedArchiveDocument[];
  attachments: NormalizedAttachmentRef[];
  securityIgnoredFiles: Array<{ path: string; reason: string }>;
  unrecognizedFiles: string[];
  skippedFiles: string[];
  warnings: string[];
  errors: Array<{ itemKey: string; message: string }>;
}

export interface BackupPlatformAdapter {
  readonly id: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
  readonly label: string;
  readonly readyForAutoParse: boolean;
  readonly version: string;
  analyze(ctx: BackupAdapterContext): Promise<Partial<BackupPreAnalysis>>;
  extract(ctx: BackupAdapterContext): Promise<BackupExtractionResult>;
}

export function parseTimestampFlexible(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number' && Number.isFinite(value)) {
    // Segundos Unix (~10 dígitos) vs Milissegundos (~13 dígitos)
    const ms = value > 1e11 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) {
        const ms = num > 1e11 ? num : num * 1000;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
      }
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('$date' in obj) {
      const inner = obj.$date;
      if (typeof inner === 'object' && inner !== null && '$numberLong' in (inner as Record<string, unknown>)) {
        return parseTimestampFlexible((inner as Record<string, unknown>).$numberLong);
      }
      return parseTimestampFlexible(inner);
    }
    if ('$numberLong' in obj) {
      return parseTimestampFlexible(obj.$numberLong);
    }
  }

  return null;
}

export function guessMimeTypeFromPath(entryPath: string): string {
  const lower = entryPath.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.rtf')) return 'application/rtf';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.pptx')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  return 'application/octet-stream';
}

export function stripHtmlSafely(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
