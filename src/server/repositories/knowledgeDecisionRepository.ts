import type { DecisionRecord, KnowledgeNote } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function listKnowledgeNotes(): Promise<KnowledgeNote[]> {
  const res = await query<KnowledgeNote>(
    `SELECT k.*,
            c.name AS category_name,
            p.title AS project_title,
            s.title AS source_title
     FROM knowledge_notes k
     LEFT JOIN categories c ON c.id = k.category_id
     LEFT JOIN projects p ON p.id = k.project_id
     LEFT JOIN sources s ON s.id = k.source_id
     ORDER BY k.updated_at DESC`
  );
  return res.rows;
}

export async function createKnowledgeNote(
  ownerUserId: string | null,
  input: {
    category_id?: string | null;
    project_id?: string | null;
    source_id?: string | null;
    source_conversation_id?: string | null;
    source_document_id?: string | null;
    title: string;
    description?: string | null;
    original_content?: string | null;
    summary?: string | null;
    interpretation?: string | null;
    confirmed_fact?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
  }
): Promise<KnowledgeNote> {
  const res = await query<KnowledgeNote>(
    `INSERT INTO knowledge_notes (
       owner_user_id, category_id, project_id, source_id, source_conversation_id, source_document_id,
       title, description, original_content, summary, interpretation, confirmed_fact,
       origin_type, validation_status, privacy_level
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      ownerUserId,
      input.category_id ?? null,
      input.project_id ?? null,
      input.source_id ?? null,
      input.source_conversation_id ?? null,
      input.source_document_id ?? null,
      input.title,
      input.description ?? null,
      input.original_content ?? null,
      input.summary ?? null,
      input.interpretation ?? null,
      input.confirmed_fact ?? null,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
    ]
  );
  return res.rows[0];
}

export async function updateKnowledgeNote(
  id: string,
  input: {
    category_id?: string | null;
    project_id?: string | null;
    title: string;
    description?: string | null;
    original_content?: string | null;
    summary?: string | null;
    interpretation?: string | null;
    confirmed_fact?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
  }
): Promise<KnowledgeNote | null> {
  const res = await query<KnowledgeNote>(
    `UPDATE knowledge_notes
     SET category_id = $2,
         project_id = $3,
         title = $4,
         description = $5,
         original_content = $6,
         summary = $7,
         interpretation = $8,
         confirmed_fact = $9,
         origin_type = $10,
         validation_status = $11,
         privacy_level = $12,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.category_id ?? null,
      input.project_id ?? null,
      input.title,
      input.description ?? null,
      input.original_content ?? null,
      input.summary ?? null,
      input.interpretation ?? null,
      input.confirmed_fact ?? null,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
    ]
  );
  return res.rows[0] ?? null;
}

export async function listDecisions(): Promise<DecisionRecord[]> {
  const res = await query<DecisionRecord>(
    `SELECT d.*, c.name AS category_name, p.title AS project_title
     FROM decisions d
     LEFT JOIN categories c ON c.id = d.category_id
     LEFT JOIN projects p ON p.id = d.project_id
     ORDER BY d.decided_at DESC`
  );
  return res.rows;
}

export async function createDecision(
  ownerUserId: string | null,
  input: {
    category_id?: string | null;
    project_id?: string | null;
    source_id?: string | null;
    title: string;
    description?: string | null;
    context?: string | null;
    decision_made: string;
    rationale?: string | null;
    decided_at?: string | null;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
  }
): Promise<DecisionRecord> {
  const res = await query<DecisionRecord>(
    `INSERT INTO decisions (
       owner_user_id, category_id, project_id, source_id, title, description,
       context, decision_made, rationale, decided_at, origin_type, validation_status, privacy_level
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, NOW()), $11, $12, $13)
     RETURNING *`,
    [
      ownerUserId,
      input.category_id ?? null,
      input.project_id ?? null,
      input.source_id ?? null,
      input.title,
      input.description ?? null,
      input.context ?? null,
      input.decision_made,
      input.rationale ?? null,
      input.decided_at ?? null,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
    ]
  );
  return res.rows[0];
}
