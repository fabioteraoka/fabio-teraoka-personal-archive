import type {
  AiIngestionQueueItem,
  AiIngestionScope,
  AiIngestionTargetKind,
  AiIntegrationKey,
  AiSourceApp,
} from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export interface StoredAiIntegrationKeyRow extends AiIntegrationKey {
  key_hash: string;
}

export async function listAiIntegrationKeys(): Promise<AiIntegrationKey[]> {
  const res = await query<AiIntegrationKey>(
    `SELECT id, name, source_app, key_prefix, scopes, last_used_at, expires_at, revoked_at, created_at
     FROM ai_integration_keys
     ORDER BY created_at DESC`
  );
  return res.rows;
}

export async function createAiIntegrationKeyRecord(input: {
  name: string;
  source_app: AiSourceApp;
  key_prefix: string;
  key_hash: string;
  scopes: AiIngestionScope[];
  created_by?: string | null;
  expires_at?: string | null;
}): Promise<AiIntegrationKey> {
  const res = await query<AiIntegrationKey>(
    `INSERT INTO ai_integration_keys (
       name, source_app, key_prefix, key_hash, scopes, created_by, expires_at
     ) VALUES ($1, $2, $3, $4, $5::text[], $6, $7)
     RETURNING id, name, source_app, key_prefix, scopes, last_used_at, expires_at, revoked_at, created_at`,
    [
      input.name,
      input.source_app,
      input.key_prefix,
      input.key_hash,
      input.scopes,
      input.created_by ?? null,
      input.expires_at ?? null,
    ]
  );
  return res.rows[0];
}

export async function findAiIntegrationKeyByHash(
  keyHash: string
): Promise<StoredAiIntegrationKeyRow | null> {
  const res = await query<StoredAiIntegrationKeyRow>(
    `SELECT id, name, source_app, key_prefix, key_hash, scopes, last_used_at, expires_at, revoked_at, created_at
     FROM ai_integration_keys
     WHERE key_hash = $1
     LIMIT 1`,
    [keyHash]
  );
  return res.rows[0] ?? null;
}

export async function touchAiIntegrationKeyLastUsed(id: string): Promise<void> {
  await query(`UPDATE ai_integration_keys SET last_used_at = NOW() WHERE id = $1`, [id]);
}

export async function revokeAiIntegrationKeyRecord(id: string): Promise<AiIntegrationKey | null> {
  const res = await query<AiIntegrationKey>(
    `UPDATE ai_integration_keys
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE id = $1
     RETURNING id, name, source_app, key_prefix, scopes, last_used_at, expires_at, revoked_at, created_at`,
    [id]
  );
  return res.rows[0] ?? null;
}

export async function findDuplicateAiIngestionItem(params: {
  source_app: AiSourceApp;
  external_id: string;
  idempotency_key?: string | null;
}): Promise<AiIngestionQueueItem | null> {
  const res = await query<AiIngestionQueueItem>(
    `SELECT *
     FROM ai_ingestion_queue
     WHERE (source_app = $1 AND external_id = $2)
        OR ($3::text IS NOT NULL AND source_app = $1 AND idempotency_key = $3)
     LIMIT 1`,
    [params.source_app, params.external_id, params.idempotency_key ?? null]
  );
  return res.rows[0] ?? null;
}

export async function createAiIngestionQueueRecord(input: {
  integration_key_id: string | null;
  source_app: AiSourceApp;
  external_id: string;
  idempotency_key?: string | null;
  target_kind: AiIngestionTargetKind;
  title: string;
  raw_content: Record<string, unknown>;
  payload_sha256: string;
  captured_at: string;
}): Promise<AiIngestionQueueItem> {
  const res = await query<AiIngestionQueueItem>(
    `INSERT INTO ai_ingestion_queue (
       integration_key_id, source_app, external_id, idempotency_key,
       target_kind, title, raw_content, payload_sha256, captured_at,
       review_status, origin_type
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'pending_review', 'ai_generated')
     RETURNING *`,
    [
      input.integration_key_id,
      input.source_app,
      input.external_id,
      input.idempotency_key ?? null,
      input.target_kind,
      input.title,
      JSON.stringify(input.raw_content),
      input.payload_sha256,
      input.captured_at,
    ]
  );
  return res.rows[0];
}

export async function listAiIngestionQueueRecords(
  status?: 'pending_review' | 'approved' | 'rejected'
): Promise<AiIngestionQueueItem[]> {
  if (status) {
    const res = await query<AiIngestionQueueItem>(
      `SELECT * FROM ai_ingestion_queue WHERE review_status = $1 ORDER BY created_at DESC LIMIT 100`,
      [status]
    );
    return res.rows;
  }
  const res = await query<AiIngestionQueueItem>(
    `SELECT * FROM ai_ingestion_queue ORDER BY created_at DESC LIMIT 100`
  );
  return res.rows;
}

export async function getAiIngestionQueueRecord(id: string): Promise<AiIngestionQueueItem | null> {
  const res = await query<AiIngestionQueueItem>(
    `SELECT * FROM ai_ingestion_queue WHERE id = $1 LIMIT 1`,
    [id]
  );
  return res.rows[0] ?? null;
}

export async function markAiIngestionReviewed(
  id: string,
  patch: {
    review_status: 'approved' | 'rejected';
    reviewed_by?: string | null;
    review_notes?: string | null;
    promoted_resource_type?: string | null;
    promoted_resource_id?: string | null;
  }
): Promise<AiIngestionQueueItem | null> {
  const res = await query<AiIngestionQueueItem>(
    `UPDATE ai_ingestion_queue
     SET review_status = $2,
         reviewed_by = $3,
         reviewed_at = NOW(),
         review_notes = $4,
         promoted_resource_type = $5,
         promoted_resource_id = $6,
         updated_at = NOW()
     WHERE id = $1 AND review_status = 'pending_review'
     RETURNING *`,
    [
      id,
      patch.review_status,
      patch.reviewed_by ?? null,
      patch.review_notes ?? null,
      patch.promoted_resource_type ?? null,
      patch.promoted_resource_id ?? null,
    ]
  );
  return res.rows[0] ?? null;
}

export async function countActiveAiKeys(): Promise<number> {
  const res = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM ai_integration_keys
     WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())`
  );
  return Number.parseInt(res.rows[0]?.count ?? '0', 10) || 0;
}

export async function countPendingAiQueue(): Promise<number> {
  const res = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM ai_ingestion_queue
     WHERE review_status = 'pending_review'`
  );
  return Number.parseInt(res.rows[0]?.count ?? '0', 10) || 0;
}
