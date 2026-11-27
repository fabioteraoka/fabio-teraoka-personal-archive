import crypto from 'crypto';
import type { ShareRecord } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function listShares(): Promise<ShareRecord[]> {
  const res = await query<ShareRecord>(
    `SELECT id, share_token, target_type, target_id, public_title, public_summary,
            permission, include_original_file, expires_at, revoked_at, is_listed_publicly, created_at
     FROM shares
     ORDER BY created_at DESC`
  );
  return res.rows;
}

export async function createShare(
  createdBy: string | null,
  input: {
    target_type: 'knowledge_note' | 'decision' | 'project' | 'document_summary';
    target_id: string;
    public_title: string;
    public_summary: string;
    expires_at?: string | null;
    is_listed_publicly: boolean;
  }
): Promise<ShareRecord> {
  const token = crypto.randomBytes(24).toString('base64url');
  const res = await query<ShareRecord>(
    `INSERT INTO shares (
       created_by, share_token, target_type, target_id, public_title, public_summary,
       permission, include_original_file, expires_at, is_listed_publicly
     ) VALUES ($1, $2, $3, $4, $5, $6, 'read', FALSE, $7::timestamptz, $8)
     RETURNING id, share_token, target_type, target_id, public_title, public_summary,
               permission, include_original_file, expires_at, revoked_at, is_listed_publicly, created_at`,
    [
      createdBy,
      token,
      input.target_type,
      input.target_id,
      input.public_title,
      input.public_summary,
      input.expires_at ?? null,
      input.is_listed_publicly,
    ]
  );
  return res.rows[0];
}

export async function revokeShare(id: string): Promise<ShareRecord | null> {
  const res = await query<ShareRecord>(
    `UPDATE shares
     SET revoked_at = NOW(), is_listed_publicly = FALSE, updated_at = NOW()
     WHERE id = $1
     RETURNING id, share_token, target_type, target_id, public_title, public_summary,
               permission, include_original_file, expires_at, revoked_at, is_listed_publicly, created_at`,
    [id]
  );
  return res.rows[0] ?? null;
}

export async function listPublicApprovedShares(): Promise<
  Array<{
    id: string;
    share_token: string;
    target_type: string;
    public_title: string;
    public_summary: string;
    expires_at: string | null;
    created_at: string;
  }>
> {
  const res = await query<{
    id: string;
    share_token: string;
    target_type: string;
    public_title: string;
    public_summary: string;
    expires_at: string | null;
    created_at: string;
  }>(
    `SELECT id, share_token, target_type, public_title, public_summary, expires_at, created_at
     FROM shares
     WHERE is_listed_publicly = TRUE
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > NOW())
     ORDER BY created_at DESC
     LIMIT 50`
  );
  return res.rows;
}

export async function getPublicShareByToken(token: string): Promise<{
  id: string;
  target_type: string;
  public_title: string;
  public_summary: string;
  expires_at: string | null;
  created_at: string;
} | null> {
  const res = await query<{
    id: string;
    target_type: string;
    public_title: string;
    public_summary: string;
    expires_at: string | null;
    created_at: string;
  }>(
    `SELECT id, target_type, public_title, public_summary, expires_at, created_at
     FROM shares
     WHERE share_token = $1
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > NOW())
     LIMIT 1`,
    [token]
  );
  return res.rows[0] ?? null;
}
