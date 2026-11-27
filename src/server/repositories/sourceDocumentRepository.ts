import type { DocumentRecord, FilePipelineStage, SourceRecord } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function listSources(): Promise<SourceRecord[]> {
  const res = await query<SourceRecord>(
    `SELECT s.*, c.name AS category_name, p.title AS project_title
     FROM sources s
     LEFT JOIN categories c ON c.id = s.category_id
     LEFT JOIN projects p ON p.id = s.project_id
     ORDER BY s.created_at DESC`
  );
  return res.rows;
}

export async function findSourceBySha256(sha256: string): Promise<SourceRecord | null> {
  const res = await query<SourceRecord>(
    `SELECT * FROM sources WHERE sha256_hash = $1 LIMIT 1`,
    [sha256]
  );
  return res.rows[0] ?? null;
}

export async function createSource(
  ownerUserId: string | null,
  input: {
    category_id?: string | null;
    project_id?: string | null;
    source_kind: string;
    title: string;
    description?: string | null;
    original_filename?: string | null;
    mime_type?: string | null;
    file_size_bytes?: number | null;
    sha256_hash?: string | null;
    storage_provider: string;
    storage_object_key?: string | null;
    import_status: string;
    pipeline_stage?: FilePipelineStage;
    file_received_at?: string | null;
    file_validated_at?: string | null;
    db_registered_at?: string | null;
    gcs_stored_at?: string | null;
    content_indexed_at?: string | null;
    storage_error?: string | null;
    origin_type?: string;
    validation_status?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<SourceRecord> {
  const res = await query<SourceRecord>(
    `INSERT INTO sources (
       owner_user_id, category_id, project_id, source_kind, title, description,
       original_filename, mime_type, file_size_bytes, sha256_hash,
       storage_provider, storage_object_key, import_status, pipeline_stage,
       file_received_at, file_validated_at, db_registered_at, gcs_stored_at, content_indexed_at,
       storage_error, origin_type, validation_status, privacy_level, metadata
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13, $14,
       $15, $16, $17, $18, $19,
       $20, $21, $22, 'private', $23::jsonb
     )
     RETURNING *`,
    [
      ownerUserId,
      input.category_id ?? null,
      input.project_id ?? null,
      input.source_kind,
      input.title,
      input.description ?? null,
      input.original_filename ?? null,
      input.mime_type ?? null,
      input.file_size_bytes ?? null,
      input.sha256_hash ?? null,
      input.storage_provider,
      input.storage_object_key ?? null,
      input.import_status,
      input.pipeline_stage ?? 'db_registered',
      input.file_received_at ?? null,
      input.file_validated_at ?? null,
      input.db_registered_at ?? new Date().toISOString(),
      input.gcs_stored_at ?? null,
      input.content_indexed_at ?? null,
      input.storage_error ?? null,
      input.origin_type ?? 'extracted_from_document',
      input.validation_status ?? 'pending',
      JSON.stringify(input.metadata ?? {}),
    ]
  );
  return res.rows[0];
}

export async function updateSourcePipeline(
  id: string,
  patch: {
    storage_provider?: string;
    storage_object_key?: string | null;
    import_status: string;
    pipeline_stage: FilePipelineStage;
    gcs_stored_at?: string | null;
    content_indexed_at?: string | null;
    storage_error?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<SourceRecord> {
  const res = await query<SourceRecord>(
    `UPDATE sources
     SET storage_provider = COALESCE($2, storage_provider),
         storage_object_key = $3,
         import_status = $4,
         pipeline_stage = $5,
         gcs_stored_at = COALESCE($6, gcs_stored_at),
         content_indexed_at = COALESCE($7, content_indexed_at),
         storage_error = $8,
         metadata = COALESCE($9::jsonb, metadata),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      patch.storage_provider ?? null,
      patch.storage_object_key ?? null,
      patch.import_status,
      patch.pipeline_stage,
      patch.gcs_stored_at ?? null,
      patch.content_indexed_at ?? null,
      patch.storage_error ?? null,
      patch.metadata ? JSON.stringify(patch.metadata) : null,
    ]
  );
  return res.rows[0];
}

export async function listDocuments(): Promise<DocumentRecord[]> {
  const res = await query<DocumentRecord>(
    `SELECT d.*, c.name AS category_name, p.title AS project_title
     FROM documents d
     LEFT JOIN categories c ON c.id = d.category_id
     LEFT JOIN projects p ON p.id = d.project_id
     ORDER BY d.created_at DESC`
  );
  return res.rows;
}

export async function createDocument(
  ownerUserId: string | null,
  input: {
    source_id?: string | null;
    category_id?: string | null;
    project_id?: string | null;
    title: string;
    description?: string | null;
    document_type: string;
    original_filename?: string | null;
    mime_type?: string | null;
    file_size_bytes?: number | null;
    sha256_hash?: string | null;
    storage_object_key?: string | null;
    original_content?: string | null;
    summary?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
    document_date?: string | null;
  }
): Promise<DocumentRecord> {
  const res = await query<DocumentRecord>(
    `INSERT INTO documents (
       owner_user_id, source_id, category_id, project_id, title, description,
       document_type, original_filename, mime_type, file_size_bytes, sha256_hash,
       storage_object_key, original_content, summary, origin_type, validation_status,
       privacy_level, document_date
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     RETURNING *`,
    [
      ownerUserId,
      input.source_id ?? null,
      input.category_id ?? null,
      input.project_id ?? null,
      input.title,
      input.description ?? null,
      input.document_type,
      input.original_filename ?? null,
      input.mime_type ?? null,
      input.file_size_bytes ?? null,
      input.sha256_hash ?? null,
      input.storage_object_key ?? null,
      input.original_content ?? null,
      input.summary ?? null,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
      input.document_date ?? null,
    ]
  );
  return res.rows[0];
}

export async function updateDocument(
  id: string,
  input: {
    category_id?: string | null;
    project_id?: string | null;
    title: string;
    description?: string | null;
    summary?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
  }
): Promise<DocumentRecord | null> {
  const res = await query<DocumentRecord>(
    `UPDATE documents
     SET category_id = $2,
         project_id = $3,
         title = $4,
         description = $5,
         summary = $6,
         origin_type = $7,
         validation_status = $8,
         privacy_level = $9,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.category_id ?? null,
      input.project_id ?? null,
      input.title,
      input.description ?? null,
      input.summary ?? null,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
    ]
  );
  return res.rows[0] ?? null;
}
