import type { Project } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function listProjects(): Promise<Project[]> {
  const res = await query<Project>(
    `SELECT p.*, c.name AS category_name
     FROM projects p
     LEFT JOIN categories c ON c.id = p.category_id
     ORDER BY
       CASE p.status
         WHEN 'active' THEN 1
         WHEN 'planning' THEN 2
         WHEN 'paused' THEN 3
         WHEN 'completed' THEN 4
         ELSE 5
       END,
       p.updated_at DESC`
  );
  return res.rows;
}

export async function createProject(
  ownerUserId: string | null,
  input: {
    category_id?: string | null;
    organization_id?: string | null;
    title: string;
    description?: string | null;
    status: string;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
    started_at?: string | null;
    target_date?: string | null;
  }
): Promise<Project> {
  const res = await query<Project>(
    `INSERT INTO projects (
       owner_user_id, category_id, organization_id, title, description,
       status, origin_type, validation_status, privacy_level, started_at, target_date
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      ownerUserId,
      input.category_id ?? null,
      input.organization_id ?? null,
      input.title,
      input.description ?? null,
      input.status,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
      input.started_at ?? null,
      input.target_date ?? null,
    ]
  );
  return res.rows[0];
}

export async function updateProject(
  id: string,
  input: {
    category_id?: string | null;
    organization_id?: string | null;
    title: string;
    description?: string | null;
    status: string;
    origin_type: string;
    validation_status: string;
    privacy_level: string;
    started_at?: string | null;
    target_date?: string | null;
  }
): Promise<Project | null> {
  const res = await query<Project>(
    `UPDATE projects
     SET category_id = $2,
         organization_id = $3,
         title = $4,
         description = $5,
         status = $6,
         origin_type = $7,
         validation_status = $8,
         privacy_level = $9,
         started_at = $10,
         target_date = $11,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.category_id ?? null,
      input.organization_id ?? null,
      input.title,
      input.description ?? null,
      input.status,
      input.origin_type,
      input.validation_status,
      input.privacy_level,
      input.started_at ?? null,
      input.target_date ?? null,
    ]
  );
  return res.rows[0] ?? null;
}
