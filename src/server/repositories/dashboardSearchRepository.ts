import type {
  DashboardSummary,
  Project,
  SearchResultItem,
} from '../../types/archive.ts';
import { query } from '../database/pool.ts';
import { listAuditLogs } from './auditRepository.ts';

export async function getDashboardSummary(): Promise<DashboardSummary> {
  const countsRes = await query<{
    conversations: number;
    documents: number;
    projects: number;
    categories: number;
    knowledge_notes: number;
    decisions: number;
    pending_validation: number;
  }>(`
    SELECT
      (SELECT COUNT(*)::int FROM conversations) AS conversations,
      (SELECT COUNT(*)::int FROM documents) AS documents,
      (SELECT COUNT(*)::int FROM projects) AS projects,
      (SELECT COUNT(*)::int FROM categories WHERE is_archived = FALSE) AS categories,
      (SELECT COUNT(*)::int FROM knowledge_notes) AS knowledge_notes,
      (SELECT COUNT(*)::int FROM decisions) AS decisions,
      (
        (SELECT COUNT(*)::int FROM conversations WHERE validation_status IN ('pending', 'needs_review')) +
        (SELECT COUNT(*)::int FROM documents WHERE validation_status IN ('pending', 'needs_review')) +
        (SELECT COUNT(*)::int FROM knowledge_notes WHERE validation_status IN ('pending', 'needs_review'))
      ) AS pending_validation
  `);

  const countsRow = countsRes.rows[0];

  const recentRes = await query<{
    id: string;
    record_type: 'conversation' | 'document' | 'project' | 'knowledge_note' | 'decision';
    title: string;
    origin_type: DashboardSummary['recentRecords'][0]['origin_type'];
    validation_status: DashboardSummary['recentRecords'][0]['validation_status'];
    category_name: string | null;
    created_at: string;
  }>(`
    SELECT * FROM (
      SELECT cv.id, 'conversation'::text AS record_type, cv.title, cv.origin_type, cv.validation_status, c.name AS category_name, cv.created_at
      FROM conversations cv LEFT JOIN categories c ON c.id = cv.category_id
      UNION ALL
      SELECT d.id, 'document'::text AS record_type, d.title, d.origin_type, d.validation_status, c.name AS category_name, d.created_at
      FROM documents d LEFT JOIN categories c ON c.id = d.category_id
      UNION ALL
      SELECT p.id, 'project'::text AS record_type, p.title, p.origin_type, p.validation_status, c.name AS category_name, p.created_at
      FROM projects p LEFT JOIN categories c ON c.id = p.category_id
      UNION ALL
      SELECT k.id, 'knowledge_note'::text AS record_type, k.title, k.origin_type, k.validation_status, c.name AS category_name, k.created_at
      FROM knowledge_notes k LEFT JOIN categories c ON c.id = k.category_id
      UNION ALL
      SELECT dc.id, 'decision'::text AS record_type, dc.title, dc.origin_type, dc.validation_status, c.name AS category_name, dc.created_at
      FROM decisions dc LEFT JOIN categories c ON c.id = dc.category_id
    ) combined
    ORDER BY created_at DESC
    LIMIT 8
  `);

  const activeProjectsRes = await query<Project>(
    `SELECT p.*, c.name AS category_name
     FROM projects p
     LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.status = 'active'
     ORDER BY p.updated_at DESC
     LIMIT 6`
  );

  const pendingRes = await query<{
    id: string;
    record_type: string;
    title: string;
    origin_type: DashboardSummary['pendingItems'][0]['origin_type'];
    created_at: string;
  }>(`
    SELECT * FROM (
      SELECT id, 'conversation'::text AS record_type, title, origin_type, created_at
      FROM conversations WHERE validation_status IN ('pending', 'needs_review')
      UNION ALL
      SELECT id, 'document'::text AS record_type, title, origin_type, created_at
      FROM documents WHERE validation_status IN ('pending', 'needs_review')
      UNION ALL
      SELECT id, 'knowledge_note'::text AS record_type, title, origin_type, created_at
      FROM knowledge_notes WHERE validation_status IN ('pending', 'needs_review')
    ) pending_all
    ORDER BY created_at DESC
    LIMIT 6
  `);

  const recentActivity = await listAuditLogs(8);

  return {
    counts: {
      conversations: countsRow?.conversations ?? 0,
      documents: countsRow?.documents ?? 0,
      projects: countsRow?.projects ?? 0,
      categories: countsRow?.categories ?? 0,
      knowledgeNotes: countsRow?.knowledge_notes ?? 0,
      decisions: countsRow?.decisions ?? 0,
      pendingValidation: countsRow?.pending_validation ?? 0,
    },
    recentRecords: recentRes.rows,
    activeProjects: activeProjectsRes.rows,
    pendingItems: pendingRes.rows,
    recentActivity,
  };
}

export async function searchArchive(filters: {
  q?: string;
  categoryId?: string;
  projectId?: string;
  originType?: string;
  validationStatus?: string;
  recordType?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<SearchResultItem[]> {
  const searchTerm = filters.q?.trim() ?? '';
  const likeTerm = searchTerm ? `%${searchTerm}%` : null;

  const res = await query<SearchResultItem>(
    `
    WITH all_items AS (
      SELECT
        cv.id,
        'conversation'::text AS record_type,
        cv.title,
        COALESCE(cv.summary, cv.description) AS excerpt,
        cv.category_id,
        c.name AS category_name,
        cv.project_id,
        p.title AS project_title,
        cv.origin_type,
        cv.validation_status,
        cv.privacy_level,
        COALESCE(cv.conversation_started_at, cv.created_at) AS created_at,
        to_tsvector('portuguese', coalesce(cv.title, '') || ' ' || coalesce(cv.description, '') || ' ' || coalesce(cv.summary, '')) AS fts_vec,
        (coalesce(cv.title, '') || ' ' || coalesce(cv.description, '') || ' ' || coalesce(cv.summary, '')) AS raw_text
      FROM conversations cv
      LEFT JOIN categories c ON c.id = cv.category_id
      LEFT JOIN projects p ON p.id = cv.project_id

      UNION ALL

      SELECT
        d.id,
        'document'::text AS record_type,
        d.title,
        COALESCE(d.summary, d.description) AS excerpt,
        d.category_id,
        c.name AS category_name,
        d.project_id,
        p.title AS project_title,
        d.origin_type,
        d.validation_status,
        d.privacy_level,
        d.created_at,
        to_tsvector('portuguese', coalesce(d.title, '') || ' ' || coalesce(d.description, '') || ' ' || coalesce(d.summary, '') || ' ' || coalesce(d.original_content, '')) AS fts_vec,
        (coalesce(d.title, '') || ' ' || coalesce(d.description, '') || ' ' || coalesce(d.summary, '') || ' ' || coalesce(d.original_content, '')) AS raw_text
      FROM documents d
      LEFT JOIN categories c ON c.id = d.category_id
      LEFT JOIN projects p ON p.id = d.project_id

      UNION ALL

      SELECT
        p.id,
        'project'::text AS record_type,
        p.title,
        p.description AS excerpt,
        p.category_id,
        c.name AS category_name,
        p.id AS project_id,
        p.title AS project_title,
        p.origin_type,
        p.validation_status,
        p.privacy_level,
        p.created_at,
        to_tsvector('portuguese', coalesce(p.title, '') || ' ' || coalesce(p.description, '')) AS fts_vec,
        (coalesce(p.title, '') || ' ' || coalesce(p.description, '')) AS raw_text
      FROM projects p
      LEFT JOIN categories c ON c.id = p.category_id

      UNION ALL

      SELECT
        k.id,
        'knowledge_note'::text AS record_type,
        k.title,
        COALESCE(k.confirmed_fact, k.summary, k.description) AS excerpt,
        k.category_id,
        c.name AS category_name,
        k.project_id,
        p.title AS project_title,
        k.origin_type,
        k.validation_status,
        k.privacy_level,
        k.created_at,
        to_tsvector('portuguese', coalesce(k.title, '') || ' ' || coalesce(k.description, '') || ' ' || coalesce(k.original_content, '') || ' ' || coalesce(k.summary, '') || ' ' || coalesce(k.confirmed_fact, '')) AS fts_vec,
        (coalesce(k.title, '') || ' ' || coalesce(k.description, '') || ' ' || coalesce(k.summary, '') || ' ' || coalesce(k.confirmed_fact, '')) AS raw_text
      FROM knowledge_notes k
      LEFT JOIN categories c ON c.id = k.category_id
      LEFT JOIN projects p ON p.id = k.project_id

      UNION ALL

      SELECT
        dc.id,
        'decision'::text AS record_type,
        dc.title,
        COALESCE(dc.decision_made, dc.description) AS excerpt,
        dc.category_id,
        c.name AS category_name,
        dc.project_id,
        p.title AS project_title,
        dc.origin_type,
        dc.validation_status,
        dc.privacy_level,
        dc.decided_at AS created_at,
        to_tsvector('portuguese', coalesce(dc.title, '') || ' ' || coalesce(dc.description, '') || ' ' || coalesce(dc.decision_made, '') || ' ' || coalesce(dc.rationale, '')) AS fts_vec,
        (coalesce(dc.title, '') || ' ' || coalesce(dc.description, '') || ' ' || coalesce(dc.decision_made, '') || ' ' || coalesce(dc.rationale, '')) AS raw_text
      FROM decisions dc
      LEFT JOIN categories c ON c.id = dc.category_id
      LEFT JOIN projects p ON p.id = dc.project_id
    )
    SELECT
      id,
      record_type,
      title,
      excerpt,
      category_id,
      category_name,
      project_id,
      project_title,
      origin_type,
      validation_status,
      privacy_level,
      created_at,
      CASE
        WHEN $1::text = '' THEN 0
        ELSE ts_rank(fts_vec, plainto_tsquery('portuguese', $1::text))
      END AS rank
    FROM all_items
    WHERE ($1::text = '' OR fts_vec @@ plainto_tsquery('portuguese', $1::text) OR raw_text ILIKE $2)
      AND ($3::uuid IS NULL OR category_id = $3::uuid)
      AND ($4::uuid IS NULL OR project_id = $4::uuid)
      AND ($5::text IS NULL OR origin_type = $5::text)
      AND ($6::text IS NULL OR validation_status = $6::text)
      AND ($7::text IS NULL OR record_type = $7::text)
      AND ($8::timestamptz IS NULL OR created_at >= $8::timestamptz)
      AND ($9::timestamptz IS NULL OR created_at <= $9::timestamptz)
    ORDER BY rank DESC, created_at DESC
    LIMIT 100
    `,
    [
      searchTerm,
      likeTerm,
      filters.categoryId || null,
      filters.projectId || null,
      filters.originType || null,
      filters.validationStatus || null,
      filters.recordType || null,
      filters.dateFrom || null,
      filters.dateTo ? `${filters.dateTo}T23:59:59Z` : null,
    ]
  );

  return res.rows;
}

export async function getTimelineEntries() {
  return searchArchive({});
}
