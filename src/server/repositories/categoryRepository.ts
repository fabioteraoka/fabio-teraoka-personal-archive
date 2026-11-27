import type { Category } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);
}

export async function listCategories(includeArchived = true): Promise<Category[]> {
  const sql = includeArchived
    ? `SELECT * FROM categories ORDER BY is_archived ASC, sort_order ASC, name ASC`
    : `SELECT * FROM categories WHERE is_archived = FALSE ORDER BY sort_order ASC, name ASC`;
  const res = await query<Category>(sql);
  return res.rows;
}

export async function createCategory(input: {
  parent_id?: string | null;
  code?: string | null;
  name: string;
  description?: string | null;
  sort_order: number;
  privacy_level: 'private' | 'restricted' | 'public_approved';
}): Promise<Category> {
  const baseSlug = slugify(input.code ? `${input.code}-${input.name}` : input.name) || 'categoria';
  const uniqueSlug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;

  const res = await query<Category>(
    `INSERT INTO categories (parent_id, code, name, slug, description, sort_order, privacy_level)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      input.parent_id ?? null,
      input.code ?? null,
      input.name,
      uniqueSlug,
      input.description ?? null,
      input.sort_order,
      input.privacy_level,
    ]
  );
  return res.rows[0];
}

export async function updateCategory(
  id: string,
  input: {
    parent_id?: string | null;
    code?: string | null;
    name: string;
    description?: string | null;
    sort_order: number;
    is_archived?: boolean;
    privacy_level: 'private' | 'restricted' | 'public_approved';
  }
): Promise<Category | null> {
  const res = await query<Category>(
    `UPDATE categories
     SET parent_id = $2,
         code = $3,
         name = $4,
         description = $5,
         sort_order = $6,
         is_archived = COALESCE($7, is_archived),
         privacy_level = $8,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      input.parent_id ?? null,
      input.code ?? null,
      input.name,
      input.description ?? null,
      input.sort_order,
      input.is_archived ?? null,
      input.privacy_level,
    ]
  );
  return res.rows[0] ?? null;
}

export async function setCategoryArchived(id: string, isArchived: boolean): Promise<Category | null> {
  const res = await query<Category>(
    `UPDATE categories
     SET is_archived = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, isArchived]
  );
  return res.rows[0] ?? null;
}
