import { sha256StringSync } from './sha256Stream.ts';

// Limite real do Firestore por documento é 1 MiB (1.048.576 bytes).
// Mantemos teto seguro de 880.000 bytes para acomodar nomes de campo, timestamps e sobrecarga BSON/protobuf.
export const SAFE_FIRESTORE_DOC_MAX_BYTES = 880_000;
export const SAFE_TEXT_CHUNK_MAX_CHARS = 180_000;
export const SAFE_FIRESTORE_BATCH_MAX_OPS = 400;

export function estimateUtf8Bytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return new TextEncoder().encode(value).byteLength + 2;
  if (Array.isArray(value)) {
    let sum = 8;
    for (const item of value) sum += estimateUtf8Bytes(item);
    return sum;
  }
  if (typeof value === 'object') {
    let sum = 16;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      sum += new TextEncoder().encode(k).byteLength + 2 + estimateUtf8Bytes(v);
    }
    return sum;
  }
  return 16;
}

export function assertFirestoreDocWithinLimit(
  docPayload: Record<string, unknown>,
  label = 'documento',
  maxBytes = SAFE_FIRESTORE_DOC_MAX_BYTES
): number {
  const estimated = estimateUtf8Bytes(docPayload);
  if (estimated > maxBytes) {
    throw new Error(
      `Documento Firestore "${label}" excederia o limite seguro (${estimated} > ${maxBytes} bytes).`
    );
  }
  return estimated;
}

/**
 * Divide textos longos em blocos sem truncamento silencioso.
 * Retorna sempre pelo menos 1 bloco quando o texto não é vazio.
 */
export function splitTextIntoChunks(
  text: string,
  maxChunkChars = SAFE_TEXT_CHUNK_MAX_CHARS
): string[] {
  if (text.length <= maxChunkChars) {
    return [text];
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += maxChunkChars) {
    chunks.push(text.slice(offset, offset + maxChunkChars));
  }
  return chunks;
}

export function makeDeterministicId(prefix: string, ...parts: string[]): string {
  const hash = sha256StringSync(parts.join('|')).slice(0, 24);
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'id';
  return `${cleanPrefix}_${hash}`;
}

export async function runInBatches<T>(
  items: T[],
  batchSize: number,
  worker: (slice: T[], batchIndex: number) => Promise<void>
): Promise<void> {
  const safeSize = Math.max(1, Math.min(batchSize, SAFE_FIRESTORE_BATCH_MAX_OPS));
  for (let i = 0; i < items.length; i += safeSize) {
    const slice = items.slice(i, i + safeSize);
    await worker(slice, Math.floor(i / safeSize));
  }
}

export function paginateArray<T>(
  items: T[],
  page = 1,
  pageSize = 25
): {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
} {
  const safePageSize = Math.max(1, Math.min(200, pageSize));
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const start = (safePage - 1) * safePageSize;
  return {
    items: items.slice(start, start + safePageSize),
    page: safePage,
    pageSize: safePageSize,
    total,
    totalPages,
    hasNextPage: safePage < totalPages,
  };
}
