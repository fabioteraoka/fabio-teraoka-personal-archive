import type { BackupAlert, BackupRestoreTest, BackupRun } from '../../types/archive.ts';
import { query } from '../database/pool.ts';

export async function listBackupRuns(limit = 20): Promise<BackupRun[]> {
  const res = await query<BackupRun>(
    `SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 100)]
  );
  return res.rows;
}

export async function getLastCompletedBackupRun(): Promise<BackupRun | null> {
  const res = await query<BackupRun>(
    `SELECT *
     FROM backup_runs
     WHERE status IN ('completed', 'verified')
       AND completed_at IS NOT NULL
       AND manifest_sha256 IS NOT NULL
     ORDER BY completed_at DESC
     LIMIT 1`
  );
  return res.rows[0] ?? null;
}

export async function createBackupRunRecord(input: {
  backup_scope: 'postgresql' | 'gcs_originals' | 'full';
  trigger_type: 'scheduled' | 'manual' | 'external_runner';
  status: 'running' | 'completed' | 'verified' | 'failed';
  destination_uri: string;
  retention_days: number;
  versioning_enabled: boolean;
  manifest_sha256?: string | null;
  size_bytes?: number | null;
  records_count?: number | null;
  error_message?: string | null;
  completed_at?: string | null;
  verified_at?: string | null;
  created_by?: string | null;
}): Promise<BackupRun> {
  const res = await query<BackupRun>(
    `INSERT INTO backup_runs (
       backup_scope, trigger_type, status, destination_uri,
       retention_days, versioning_enabled, manifest_sha256,
       size_bytes, records_count, error_message,
       completed_at, verified_at, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      input.backup_scope,
      input.trigger_type,
      input.status,
      input.destination_uri,
      input.retention_days,
      input.versioning_enabled,
      input.manifest_sha256 ?? null,
      input.size_bytes ?? null,
      input.records_count ?? null,
      input.error_message ?? null,
      input.completed_at ?? null,
      input.verified_at ?? null,
      input.created_by ?? null,
    ]
  );
  return res.rows[0];
}

export async function listBackupRestoreTests(limit = 20): Promise<BackupRestoreTest[]> {
  const res = await query<BackupRestoreTest>(
    `SELECT * FROM backup_restore_tests ORDER BY tested_at DESC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 100)]
  );
  return res.rows;
}

export async function getLastBackupRestoreTest(): Promise<BackupRestoreTest | null> {
  const res = await query<BackupRestoreTest>(
    `SELECT * FROM backup_restore_tests ORDER BY tested_at DESC LIMIT 1`
  );
  return res.rows[0] ?? null;
}

export async function createBackupRestoreTestRecord(input: {
  backup_run_id?: string | null;
  isolated_environment: string;
  status: 'passed' | 'failed';
  integrity_verified: boolean;
  duration_ms?: number | null;
  notes?: string | null;
  created_by?: string | null;
}): Promise<BackupRestoreTest> {
  const res = await query<BackupRestoreTest>(
    `INSERT INTO backup_restore_tests (
       backup_run_id, isolated_environment, status, integrity_verified, duration_ms, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      input.backup_run_id ?? null,
      input.isolated_environment,
      input.status,
      input.integrity_verified,
      input.duration_ms ?? null,
      input.notes ?? null,
      input.created_by ?? null,
    ]
  );
  return res.rows[0];
}

export async function listBackupAlerts(includeResolved = false): Promise<BackupAlert[]> {
  const res = await query<BackupAlert>(
    includeResolved
      ? `SELECT * FROM backup_alerts ORDER BY created_at DESC LIMIT 50`
      : `SELECT * FROM backup_alerts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 50`
  );
  return res.rows;
}

export async function createBackupAlertRecord(input: {
  severity: 'warning' | 'critical';
  alert_type: 'backup_failed' | 'rpo_exceeded' | 'integrity_mismatch' | 'restore_test_failed';
  message: string;
  backup_run_id?: string | null;
}): Promise<BackupAlert> {
  const res = await query<BackupAlert>(
    `INSERT INTO backup_alerts (severity, alert_type, message, backup_run_id)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [input.severity, input.alert_type, input.message, input.backup_run_id ?? null]
  );
  return res.rows[0];
}

export async function resolveBackupAlertRecord(id: string): Promise<BackupAlert | null> {
  const res = await query<BackupAlert>(
    `UPDATE backup_alerts
     SET resolved_at = COALESCE(resolved_at, NOW())
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  return res.rows[0] ?? null;
}
