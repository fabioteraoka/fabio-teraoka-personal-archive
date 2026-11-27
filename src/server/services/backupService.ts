import crypto from 'crypto';
import { z } from 'zod';
import type {
  BackupAlert,
  BackupOverview,
  BackupRestoreTest,
  BackupRun,
} from '../../types/archive.ts';
import { getServerConfig, type AppServerConfig } from '../config/env.ts';
import { recordAuditLog } from '../repositories/auditRepository.ts';
import {
  createBackupAlertRecord,
  createBackupRestoreTestRecord,
  createBackupRunRecord,
  getLastBackupRestoreTest,
  getLastCompletedBackupRun,
  listBackupAlerts,
  listBackupRestoreTests,
  listBackupRuns,
  resolveBackupAlertRecord,
} from '../repositories/backupRepository.ts';

export const BackupRunInputSchema = z.object({
  backup_scope: z.enum(['postgresql', 'gcs_originals', 'full']),
  trigger_type: z.enum(['scheduled', 'manual', 'external_runner']).default('external_runner'),
  status: z.enum(['completed', 'verified', 'failed']),
  destination_uri: z.string().trim().min(3, 'Informe o destino independente do backup.').max(300),
  retention_days: z.coerce.number().int().min(1).max(3650).optional(),
  versioning_enabled: z.boolean().optional(),
  manifest_sha256: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{64}$/i, 'manifest_sha256 deve ser um hash SHA-256 hexadecimal de 64 caracteres.')
    .nullable()
    .optional(),
  size_bytes: z.coerce.number().int().min(0).nullable().optional(),
  records_count: z.coerce.number().int().min(0).nullable().optional(),
  error_message: z.string().trim().max(1000).nullable().optional(),
});

export const BackupRestoreTestInputSchema = z.object({
  backup_run_id: z.string().uuid().nullable().optional(),
  isolated_environment: z
    .string()
    .trim()
    .min(2, 'Identifique o ambiente isolado usado no teste de restauração.')
    .max(160),
  status: z.enum(['passed', 'failed']),
  integrity_verified: z.boolean(),
  duration_ms: z.coerce.number().int().min(0).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export function verifyBackupRunnerToken(
  authHeader: string | undefined,
  config: Pick<AppServerConfig, 'backupRunnerToken'> = getServerConfig()
): boolean {
  if (!config.backupRunnerToken || !authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice('Bearer '.length).trim();
  const expectedBuf = Buffer.from(config.backupRunnerToken, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function isIndependentBackupDestination(
  destinationUri: string,
  primaryGcsBucket: string | null
): boolean {
  const normalizedDest = destinationUri.trim().toLowerCase();
  if (!primaryGcsBucket) return true;
  const primaryPrefix = `gs://${primaryGcsBucket.trim().toLowerCase()}`;
  return normalizedDest !== primaryPrefix && !normalizedDest.startsWith(`${primaryPrefix}/`);
}

export interface BackupServiceDeps {
  getConfig?: () => AppServerConfig;
  createBackupRun?: typeof createBackupRunRecord;
  createRestoreTest?: typeof createBackupRestoreTestRecord;
  createAlert?: typeof createBackupAlertRecord;
  recordAuditLog?: typeof recordAuditLog;
}

export async function recordBackupExecution(
  input: z.infer<typeof BackupRunInputSchema>,
  actor: { userId: string | null; email: string | null },
  deps: BackupServiceDeps = {}
): Promise<{
  ok: boolean;
  run?: BackupRun;
  alertCreated?: BackupAlert | null;
  error?: string;
  message?: string;
}> {
  const config = (deps.getConfig ?? getServerConfig)();
  const insertRun = deps.createBackupRun ?? createBackupRunRecord;
  const insertAlert = deps.createAlert ?? createBackupAlertRecord;
  const writeAudit = deps.recordAuditLog ?? recordAuditLog;

  if (!isIndependentBackupDestination(input.destination_uri, config.gcsBucketName)) {
    return {
      ok: false,
      error: 'INDEPENDENT_DESTINATION_REQUIRED',
      message:
        'O destino de backup deve ser independente do bucket primário configurado em GCS_BUCKET_NAME.',
    };
  }

  if ((input.status === 'completed' || input.status === 'verified') && !input.manifest_sha256) {
    const failedIntegrityRun = await insertRun({
      backup_scope: input.backup_scope,
      trigger_type: input.trigger_type,
      status: 'failed',
      destination_uri: input.destination_uri,
      retention_days: input.retention_days ?? config.backupRetentionDays,
      versioning_enabled: input.versioning_enabled ?? config.backupVersioningEnabled,
      manifest_sha256: null,
      size_bytes: input.size_bytes ?? null,
      records_count: input.records_count ?? null,
      error_message: 'Backup concluído sem manifest_sha256 para verificação de integridade.',
      completed_at: null,
      verified_at: null,
      created_by: actor.userId,
    });

    const alertCreated = await insertAlert({
      severity: 'critical',
      alert_type: 'integrity_mismatch',
      message:
        'Execução de backup rejeitada/alertada por ausência de manifest_sha256 verificável.',
      backup_run_id: failedIntegrityRun.id,
    });

    return {
      ok: false,
      run: failedIntegrityRun,
      alertCreated,
      error: 'INTEGRITY_HASH_REQUIRED',
      message:
        'Um backup concluído ou verificado exige manifest_sha256 para comprovar integridade.',
    };
  }

  const nowIso = new Date().toISOString();
  const run = await insertRun({
    backup_scope: input.backup_scope,
    trigger_type: input.trigger_type,
    status: input.status,
    destination_uri: input.destination_uri,
    retention_days: input.retention_days ?? config.backupRetentionDays,
    versioning_enabled: input.versioning_enabled ?? config.backupVersioningEnabled,
    manifest_sha256: input.manifest_sha256 ?? null,
    size_bytes: input.size_bytes ?? null,
    records_count: input.records_count ?? null,
    error_message: input.error_message ?? null,
    completed_at: input.status === 'completed' || input.status === 'verified' ? nowIso : null,
    verified_at: input.status === 'verified' ? nowIso : null,
    created_by: actor.userId,
  });

  let alertCreated: BackupAlert | null = null;
  if (input.status === 'failed') {
    alertCreated = await insertAlert({
      severity: 'critical',
      alert_type: 'backup_failed',
      message:
        input.error_message ??
        `Falha na execução de backup (${input.backup_scope}) para destino independente.`,
      backup_run_id: run.id,
    });
  }

  await writeAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: input.status === 'failed' ? 'backup.run_failed' : 'backup.run_recorded',
    resourceType: 'backup_run',
    resourceId: run.id,
    summary: `Execução de backup (${run.backup_scope}) registrada com status "${run.status}".`,
  });

  return { ok: true, run, alertCreated };
}

export async function recordBackupRestoreDrill(
  input: z.infer<typeof BackupRestoreTestInputSchema>,
  actor: { userId: string | null; email: string | null },
  deps: BackupServiceDeps = {}
): Promise<{ test: BackupRestoreTest; alertCreated: BackupAlert | null }> {
  const insertTest = deps.createRestoreTest ?? createBackupRestoreTestRecord;
  const insertAlert = deps.createAlert ?? createBackupAlertRecord;
  const writeAudit = deps.recordAuditLog ?? recordAuditLog;

  const test = await insertTest({
    backup_run_id: input.backup_run_id ?? null,
    isolated_environment: input.isolated_environment,
    status: input.status,
    integrity_verified: input.integrity_verified,
    duration_ms: input.duration_ms ?? null,
    notes: input.notes ?? null,
    created_by: actor.userId,
  });

  let alertCreated: BackupAlert | null = null;
  if (input.status === 'failed' || !input.integrity_verified) {
    alertCreated = await insertAlert({
      severity: 'critical',
      alert_type: 'restore_test_failed',
      message: `Teste de restauração em ambiente isolado "${input.isolated_environment}" falhou ou teve integridade não verificada.`,
      backup_run_id: input.backup_run_id ?? null,
    });
  }

  await writeAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: 'backup.restore_test',
    resourceType: 'backup_restore_test',
    resourceId: test.id,
    summary: `Teste de restauração isolada (${test.isolated_environment}) registrado: ${test.status}.`,
  });

  return { test, alertCreated };
}

export async function getBackupOverview(): Promise<BackupOverview> {
  const config = getServerConfig();
  const [lastCompletedBackup, lastRestoreTest, runs, restoreTests, alerts] = await Promise.all([
    getLastCompletedBackupRun(),
    getLastBackupRestoreTest(),
    listBackupRuns(15),
    listBackupRestoreTests(10),
    listBackupAlerts(false),
  ]);

  const hasExternalRun = runs.some(
    (run) =>
      (run.trigger_type === 'external_runner' || run.trigger_type === 'scheduled') &&
      (run.status === 'completed' || run.status === 'verified')
  );
  const hasScheduledRun = runs.some(
    (run) =>
      run.trigger_type === 'scheduled' &&
      (run.status === 'completed' || run.status === 'verified')
  );

  return {
    policy: {
      enabled: config.backupEnabled,
      destinationConfigured: config.backupDestinationConfigured,
      retentionDays: config.backupRetentionDays,
      versioningEnabled: config.backupVersioningEnabled,
      maxAgeHours: config.backupMaxAgeHours,
      runnerTokenConfigured: config.backupRunnerTokenConfigured,
      externalRunnerConfigured: config.backupRunnerTokenConfigured && hasExternalRun,
      schedulerConfigured: hasScheduledRun,
    },
    lastCompletedBackup,
    lastRestoreTest,
    runs,
    restoreTests,
    alerts,
  };
}

export { resolveBackupAlertRecord };
