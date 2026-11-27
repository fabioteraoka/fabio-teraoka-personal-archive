import type { AuditLog } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function recordAuditLog(params: {
  actorUserId?: string | null;
  actorEmail?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  summary: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await query(
    `INSERT INTO audit_logs (
       actor_user_id, actor_email, action, resource_type, resource_id, summary, ip_address, user_agent, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      params.actorUserId ?? null,
      params.actorEmail ?? null,
      params.action,
      params.resourceType,
      params.resourceId ?? null,
      params.summary,
      params.ipAddress ?? null,
      params.userAgent ?? null,
      JSON.stringify(params.metadata ?? {}),
    ]
  );
}

export async function listAuditLogs(limit = 50): Promise<AuditLog[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const res = await query<AuditLog>(
    `SELECT id, actor_email, action, resource_type, resource_id, summary, created_at
     FROM audit_logs
     ORDER BY created_at DESC
     LIMIT $1`,
    [safeLimit]
  );
  return res.rows;
}
