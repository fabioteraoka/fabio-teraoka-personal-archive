import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getServerConfig } from '../config/env.ts';
import { getMigrationStatus } from '../database/migrator.ts';
import { isDatabaseConfigured, query } from '../database/pool.ts';
import { getStorageService } from '../storage/StorageService.ts';
import type {
  DiagnosticsReport,
  IntegrationDiagnostic,
} from '../../types/archive.ts';

export type DiagnosticTargetId = IntegrationDiagnostic['id'];

export interface RunDiagnosticsOptions {
  liveTest: boolean;
  target?: DiagnosticTargetId;
  isDevBypass?: boolean;
}

function shouldRunLiveTest(options: RunDiagnosticsOptions, id: DiagnosticTargetId): boolean {
  if (!options.liveTest) return false;
  return !options.target || options.target === id;
}

function sanitizeDatabaseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Falha ao conectar ao PostgreSQL.';
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[DATABASE_URL_PROTEGIDA]')
    .slice(0, 200);
}

function sanitizeNetworkError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Erro de comunicação externa.';
  if (raw.includes('AbortError') || raw.includes('aborted')) {
    return 'Tempo limite excedido (5s) ao consultar o endpoint externo.';
  }
  return raw.slice(0, 200);
}

function formatDateTimePtBr(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

async function diagnosePostgresql(options: RunDiagnosticsOptions): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const requiredVars = [
    {
      name: 'DATABASE_URL',
      scope: 'server' as const,
      present: Boolean(config.databaseUrl),
      required: true,
    },
  ];

  if (!config.databaseUrl) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL / Neon',
      status: 'not_configured',
      testedAt: null,
      summary: 'Variável DATABASE_URL não configurada no servidor.',
      blocker: 'Nenhuma string de conexão PostgreSQL/Neon foi definida nas variáveis de ambiente.',
      nextAction:
        'Provisionar banco PostgreSQL no Neon com sslmode=require e configurar DATABASE_URL no servidor.',
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Não configurado' },
        { label: 'Conexão', value: 'Desconectado' },
        { label: 'Migrations aplicadas', value: '—' },
        { label: 'Migrations pendentes', value: '—' },
      ],
      canLiveTest: false,
    };
  }

  if (!shouldRunLiveTest(options, 'postgresql')) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL / Neon',
      status: 'not_tested',
      testedAt: null,
      summary: 'DATABASE_URL definida no servidor; conexão ativa e migrations ainda não testadas.',
      blocker: 'A conexão real com o Neon e o estado das migrations ainda não foram verificados nesta sessão.',
      nextAction: 'Executar o teste de conexão para validar latência, acesso e migrations pendentes.',
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Configurado' },
        { label: 'Conexão', value: 'Não testada' },
        { label: 'Migrations aplicadas', value: 'Não verificado' },
        { label: 'Migrations pendentes', value: 'Não verificado' },
      ],
      canLiveTest: true,
    };
  }

  const startedAt = Date.now();
  const testedAt = new Date().toISOString();

  try {
    await query('SELECT 1 AS ok');
    const latencyMs = Date.now() - startedAt;
    const migrations = await getMigrationStatus();
    const pendingCount = migrations.pending.length;

    return {
      id: 'postgresql',
      name: 'PostgreSQL / Neon',
      status: 'connected',
      testedAt,
      summary:
        pendingCount > 0
          ? `Conectado ao PostgreSQL (${latencyMs} ms), porém existem ${pendingCount} migration(s) pendente(s).`
          : `Conectado ao PostgreSQL (${latencyMs} ms) com todas as migrations aplicadas.`,
      blocker:
        pendingCount > 0
          ? `Migrations pendentes de aplicação: ${migrations.pending.join(', ')}.`
          : null,
      nextAction:
        pendingCount > 0
          ? 'Executar as migrations pendentes para alinhar o schema do banco.'
          : null,
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Configurado' },
        { label: 'Conexão', value: 'Conectado' },
        { label: 'Latência', value: `${latencyMs} ms` },
        { label: 'Migrations aplicadas', value: String(migrations.applied.length) },
        { label: 'Migrations pendentes', value: String(pendingCount) },
      ],
      canLiveTest: true,
    };
  } catch (err) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL / Neon',
      status: 'error',
      testedAt,
      summary: 'DATABASE_URL presente, mas a conexão real com o PostgreSQL falhou.',
      blocker: sanitizeDatabaseError(err),
      nextAction:
        'Verificar se o projeto Neon está ativo, se o SSL está exigido (sslmode=require) e se as credenciais da DATABASE_URL são válidas.',
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Configurado' },
        { label: 'Conexão', value: 'Erro de conexão' },
        { label: 'Migrations aplicadas', value: '—' },
        { label: 'Migrations pendentes', value: '—' },
      ],
      canLiveTest: true,
    };
  }
}

async function diagnoseFirebaseAuth(options: RunDiagnosticsOptions): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const clientConfigured = config.firebaseClientConfigured;
  const serverConfigured = Boolean(config.firebaseProjectId);
  const adminConfigured = Boolean(config.adminFirebaseUid || config.adminEmail);
  const anyClientVar = Object.values(config.firebaseClientVars).some(Boolean);

  const requiredVars = [
    {
      name: 'VITE_FIREBASE_API_KEY',
      scope: 'client' as const,
      present: config.firebaseClientVars.apiKey,
      required: true,
    },
    {
      name: 'VITE_FIREBASE_AUTH_DOMAIN',
      scope: 'client' as const,
      present: config.firebaseClientVars.authDomain,
      required: true,
    },
    {
      name: 'VITE_FIREBASE_PROJECT_ID',
      scope: 'client' as const,
      present: config.firebaseClientVars.projectId,
      required: true,
    },
    {
      name: 'VITE_FIREBASE_APP_ID',
      scope: 'client' as const,
      present: config.firebaseClientVars.appId,
      required: true,
    },
    {
      name: 'FIREBASE_PROJECT_ID',
      scope: 'server' as const,
      present: serverConfigured,
      required: true,
    },
    {
      name: 'ADMIN_EMAIL',
      scope: 'server' as const,
      present: Boolean(config.adminEmail),
      required: false,
    },
    {
      name: 'ADMIN_FIREBASE_UID',
      scope: 'server' as const,
      present: Boolean(config.adminFirebaseUid),
      required: false,
    },
  ];

  const adminLabel = adminConfigured
    ? config.adminFirebaseUid && config.adminEmail
      ? 'UID + E-mail definidos'
      : config.adminFirebaseUid
        ? 'Restrito por UID'
        : 'Restrito por E-mail'
    : 'Não configurado';

  const clientLabel = clientConfigured
    ? 'Configurado'
    : anyClientVar
      ? 'Incompleto'
      : 'Não configurado';

  const baseMetrics = [
    { label: 'Cliente (Web SDK)', value: clientLabel },
    { label: 'Servidor (Admin SDK)', value: serverConfigured ? 'Configurado' : 'Não configurado' },
    { label: 'Administrador autorizado', value: adminLabel },
    { label: 'Modo bypass dev', value: config.devAuthBypass ? 'Ativo (dev)' : 'Desativado' },
  ];

  if (!anyClientVar && !serverConfigured && !adminConfigured) {
    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'not_configured',
      testedAt: null,
      summary: 'Autenticação Google via Firebase não configurada no cliente nem no servidor.',
      blocker:
        'Ausência das credenciais Web SDK (VITE_FIREBASE_*), FIREBASE_PROJECT_ID no servidor e identificador do administrador (ADMIN_EMAIL ou ADMIN_FIREBASE_UID).',
      nextAction:
        'Configurar projeto no Firebase Console com login Google e definir todas as variáveis de cliente, servidor e administrador.',
      requiredVars,
      metrics: baseMetrics,
      canLiveTest: false,
    };
  }

  const missingScopes: string[] = [];
  if (!clientConfigured) missingScopes.push('Cliente Web SDK (VITE_FIREBASE_*)');
  if (!serverConfigured) missingScopes.push('Servidor (FIREBASE_PROJECT_ID)');
  if (!adminConfigured) missingScopes.push('Administrador autorizado (ADMIN_EMAIL ou ADMIN_FIREBASE_UID)');

  if (missingScopes.length > 0) {
    let serverCheckMetric: { label: string; value: string } | null = null;
    let testedAt: string | null = null;

    if (shouldRunLiveTest(options, 'firebase_auth') && serverConfigured) {
      testedAt = new Date().toISOString();
      const jwkResult = await testFirebaseJwksAndSdk(config.firebaseProjectId!);
      serverCheckMetric = {
        label: 'Chaves públicas Firebase',
        value: jwkResult.ok ? `Acessível (${jwkResult.latencyMs} ms)` : 'Erro de acesso',
      };
    }

    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'configured',
      testedAt,
      summary: `Configuração parcial: pendente ${missingScopes.join(', ')}.`,
      blocker: `Faltam variáveis obrigatórias para fluxo completo em: ${missingScopes.join('; ')}.`,
      nextAction: `Definir as variáveis ausentes para ${missingScopes[0]} e executar o teste de conexão.`,
      requiredVars,
      metrics: serverCheckMetric ? [...baseMetrics, serverCheckMetric] : baseMetrics,
      canLiveTest: serverConfigured,
    };
  }

  if (!shouldRunLiveTest(options, 'firebase_auth')) {
    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'not_tested',
      testedAt: null,
      summary: 'Cliente, servidor e administrador configurados; validação externa ainda não executada.',
      blocker: 'A inicialização do Firebase Admin SDK e o acesso às chaves públicas JWKS ainda não foram testados.',
      nextAction: 'Executar o teste de conexão para confirmar o suporte à verificação de tokens ID no servidor.',
      requiredVars,
      metrics: baseMetrics,
      canLiveTest: true,
    };
  }

  const testedAt = new Date().toISOString();
  const check = await testFirebaseJwksAndSdk(config.firebaseProjectId!);

  if (!check.ok) {
    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'error',
      testedAt,
      summary: 'Variáveis definidas, mas a verificação real de infraestrutura do Firebase falhou.',
      blocker: check.error ?? 'Falha ao validar infraestrutura de tokens do Firebase.',
      nextAction:
        'Confirmar o FIREBASE_PROJECT_ID e garantir conectividade HTTPS de saída para www.googleapis.com.',
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Chaves públicas Firebase', value: 'Indisponível' },
      ],
      canLiveTest: true,
    };
  }

  return {
    id: 'firebase_auth',
    name: 'Firebase Authentication',
    status: 'connected',
    testedAt,
    summary: `Firebase Admin SDK inicializado e endpoint de chaves públicas acessível (${check.latencyMs} ms).`,
    blocker: null,
    nextAction: null,
    requiredVars,
    metrics: [
      ...baseMetrics,
      { label: 'Chaves públicas Firebase', value: `Acessível (${check.latencyMs} ms)` },
    ],
    canLiveTest: true,
  };
}

async function testFirebaseJwksAndSdk(
  projectId: string
): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const app = getApps().length ? getApp() : initializeApp({ projectId });
    getAuth(app);

    const response = await fetch(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      return {
        ok: false,
        latencyMs,
        error: `Endpoint JWKS do Firebase retornou HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as { keys?: unknown[] };
    if (!Array.isArray(payload.keys) || payload.keys.length === 0) {
      return {
        ok: false,
        latencyMs,
        error: 'Resposta JWKS do Firebase não contém chaves públicas válidas.',
      };
    }

    return { ok: true, latencyMs };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: sanitizeNetworkError(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function diagnoseGoogleCloudStorage(
  options: RunDiagnosticsOptions
): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const requiredVars = [
    {
      name: 'GCS_BUCKET_NAME',
      scope: 'server' as const,
      present: Boolean(config.gcsBucketName),
      required: true,
    },
    {
      name: 'STORAGE_DRIVER',
      scope: 'server' as const,
      present: Boolean(process.env.STORAGE_DRIVER?.trim()),
      required: false,
    },
    {
      name: 'GOOGLE_APPLICATION_CREDENTIALS',
      scope: 'server' as const,
      present: config.googleCredentialsConfigured,
      required: false,
    },
    {
      name: 'MAX_UPLOAD_SIZE_MB',
      scope: 'server' as const,
      present: Boolean(process.env.MAX_UPLOAD_SIZE_MB?.trim()),
      required: false,
    },
  ];

  if (!config.gcsBucketName) {
    return {
      id: 'gcs_storage',
      name: 'Google Cloud Storage',
      status: 'not_configured',
      testedAt: null,
      summary: 'Bucket GCS não configurado; upload de arquivos originais e processados indisponível.',
      blocker: 'A variável obrigatória GCS_BUCKET_NAME não está definida no ambiente do servidor.',
      nextAction:
        'Criar um bucket privado no Google Cloud Storage, definir GCS_BUCKET_NAME e configurar credenciais GCP (ADC ou GOOGLE_APPLICATION_CREDENTIALS).',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Bucket', value: 'Não configurado' },
        { label: 'Upload de arquivos', value: 'Indisponível' },
        { label: 'Limite por arquivo', value: `${config.maxUploadSizeMb} MB` },
      ],
      canLiveTest: false,
    };
  }

  if (!shouldRunLiveTest(options, 'gcs_storage')) {
    return {
      id: 'gcs_storage',
      name: 'Google Cloud Storage',
      status: 'not_tested',
      testedAt: null,
      summary: 'Bucket definido no servidor; conexão real e permissão de acesso ainda não verificadas.',
      blocker: 'A existência do bucket e a validade das credenciais GCP ainda não foram testadas.',
      nextAction: 'Executar o teste de conexão para confirmar disponibilidade real de upload no bucket.',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Bucket', value: 'Configurado' },
        { label: 'Upload de arquivos', value: 'Aguardando teste' },
        { label: 'Limite por arquivo', value: `${config.maxUploadSizeMb} MB` },
      ],
      canLiveTest: true,
    };
  }

  const testedAt = new Date().toISOString();
  const result = await getStorageService().testConnection();

  if (!result.ok) {
    return {
      id: 'gcs_storage',
      name: 'Google Cloud Storage',
      status: 'error',
      testedAt,
      summary: 'Bucket configurado, porém falhou o teste real de conexão com o Google Cloud Storage.',
      blocker: result.error ?? 'Falha ao validar acesso ao bucket configurado.',
      nextAction:
        'Confirmar o nome do bucket em GCS_BUCKET_NAME, a existência do bucket no GCP e as permissões da conta de serviço (ADC ou GOOGLE_APPLICATION_CREDENTIALS).',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Bucket', value: 'Configurado' },
        { label: 'Conexão GCS', value: 'Erro de acesso' },
        { label: 'Upload de arquivos', value: 'Indisponível' },
        { label: 'Limite por arquivo', value: `${config.maxUploadSizeMb} MB` },
      ],
      canLiveTest: true,
    };
  }

  return {
    id: 'gcs_storage',
    name: 'Google Cloud Storage',
    status: 'connected',
    testedAt,
    summary: `Bucket acessível (${result.latencyMs ?? 0} ms); upload de arquivos originais e artefatos disponível.`,
    blocker: null,
    nextAction: null,
    requiredVars,
    metrics: [
      { label: 'Driver', value: config.storageDriver.toUpperCase() },
      { label: 'Bucket', value: 'Configurado' },
      { label: 'Conexão GCS', value: `Conectado (${result.latencyMs ?? 0} ms)` },
      { label: 'Upload de arquivos', value: 'Disponível' },
      { label: 'Limite por arquivo', value: `${config.maxUploadSizeMb} MB` },
    ],
    canLiveTest: true,
  };
}

function diagnoseAiApi(): IntegrationDiagnostic {
  const config = getServerConfig();
  const requiredVars = [
    {
      name: 'GEMINI_API_KEY',
      scope: 'server' as const,
      present: config.geminiApiKeyConfigured,
      required: true,
    },
  ];

  if (!config.geminiApiKeyConfigured) {
    return {
      id: 'ai_api',
      name: 'API de integração com IAs',
      status: 'not_configured',
      testedAt: null,
      summary: 'Endpoint de integração com IAs não implementado no MVP 1.0 e chave de API ausente.',
      blocker:
        'Não há rota server-side (/api/ai/*) implementada nesta versão e a variável GEMINI_API_KEY não está definida.',
      nextAction:
        'Definir GEMINI_API_KEY nos segredos do servidor e implementar os endpoints /api/ai/* na Fase 2 caso deseje análise automática por IA.',
      requiredVars,
      metrics: [
        { label: 'Implementação', value: 'Não implementada (MVP 1.0)' },
        { label: 'Disponibilidade do endpoint', value: 'Indisponível (/api/ai/*)' },
        { label: 'Chave no servidor', value: 'Ausente' },
      ],
      canLiveTest: false,
    };
  }

  return {
    id: 'ai_api',
    name: 'API de integração com IAs',
    status: 'configured',
    testedAt: null,
    summary:
      'GEMINI_API_KEY presente no servidor, porém o endpoint /api/ai/* ainda não foi implementado.',
    blocker:
      'O módulo de proxy server-side para chamadas de IA não faz parte do escopo ativo do MVP 1.0; a presença da chave não ativa chamadas de IA.',
    nextAction:
      'Implementar rotas autenticadas /api/ai/* com @google/genai no backend antes de habilitar funcionalidades assistidas por IA.',
    requiredVars,
    metrics: [
      { label: 'Implementação', value: 'Não implementada (MVP 1.0)' },
      { label: 'Disponibilidade do endpoint', value: 'Indisponível (/api/ai/*)' },
      { label: 'Chave no servidor', value: 'Definida (sem endpoint)' },
    ],
    canLiveTest: false,
  };
}

async function diagnoseBackup(options: RunDiagnosticsOptions): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const requiredVars = [
    {
      name: 'BACKUP_ENABLED',
      scope: 'server' as const,
      present: config.backupEnabled,
      required: true,
    },
    {
      name: 'BACKUP_DESTINATION',
      scope: 'server' as const,
      present: config.backupDestinationConfigured,
      required: true,
    },
  ];

  let lastBackupAt: string | null = null;
  let backupAuditState: 'found' | 'none' | 'db_unavailable' | 'bypass_protected' = 'none';

  if (options.isDevBypass) {
    backupAuditState = 'bypass_protected';
  } else if (!isDatabaseConfigured()) {
    backupAuditState = 'db_unavailable';
  } else {
    try {
      const res = await query<{ created_at: string }>(
        `SELECT created_at
         FROM audit_logs
         WHERE action = 'system.backup_confirmed'
         ORDER BY created_at DESC
         LIMIT 1`
      );
      if (res.rows[0]?.created_at) {
        lastBackupAt = res.rows[0].created_at;
        backupAuditState = 'found';
      } else {
        backupAuditState = 'none';
      }
    } catch {
      backupAuditState = 'db_unavailable';
    }
  }

  const lastBackupValue =
    backupAuditState === 'found' && lastBackupAt
      ? formatDateTimePtBr(lastBackupAt)
      : backupAuditState === 'bypass_protected'
        ? 'Ocultado em modo bypass'
        : backupAuditState === 'db_unavailable'
          ? 'Indisponível (sem PostgreSQL)'
          : 'Nenhum backup confirmado';

  const baseMetrics = [
    { label: 'Configuração de rotina', value: config.backupEnabled ? 'Habilitada' : 'Desabilitada' },
    {
      label: 'Destino de backup',
      value: config.backupDestinationConfigured ? 'Definido' : 'Não definido',
    },
    { label: 'Último backup confirmado', value: lastBackupValue },
  ];

  if (!config.backupEnabled && !config.backupDestinationConfigured) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'not_configured',
      testedAt: null,
      summary: 'Rotina e destino de backup externo ainda não configurados.',
      blocker:
        'As variáveis BACKUP_ENABLED e BACKUP_DESTINATION não estão configuradas e não há política automatizada declarada à aplicação.',
      nextAction:
        'Habilitar retenção/snapshots no Neon PostgreSQL, definir BACKUP_DESTINATION (bucket secundário) e ativar BACKUP_ENABLED=true.',
      requiredVars,
      metrics: baseMetrics,
      canLiveTest: false,
    };
  }

  if (!config.backupEnabled || !config.backupDestinationConfigured) {
    const missing = !config.backupEnabled ? 'BACKUP_ENABLED=true' : 'BACKUP_DESTINATION';
    return {
      id: 'backup',
      name: 'Backup',
      status: 'configured',
      testedAt: null,
      summary: `Configuração de backup incompleta (falta ${missing}).`,
      blocker: `Variável obrigatória ausente ou inativa para confirmação de backup: ${missing}.`,
      nextAction: `Definir ${missing} no ambiente do servidor e executar o primeiro backup com registro de confirmação.`,
      requiredVars,
      metrics: baseMetrics,
      canLiveTest: false,
    };
  }

  if (backupAuditState === 'found' && lastBackupAt) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'configured',
      testedAt: new Date().toISOString(),
      summary: `Backup configurado com última confirmação registrada em ${formatDateTimePtBr(lastBackupAt)}.`,
      blocker:
        'O sistema registra confirmações na auditoria, mas não executa teste ativo de restauração automática no destino externo.',
      nextAction:
        'Manter snapshots periódicos no Neon/GCS e validar periodicamente a restauração em ambiente isolado.',
      requiredVars,
      metrics: baseMetrics,
      canLiveTest: false,
    };
  }

  return {
    id: 'backup',
    name: 'Backup',
    status: 'not_tested',
    testedAt: null,
    summary: 'Variáveis de backup configuradas, sem nenhum backup confirmado até o momento.',
    blocker:
      backupAuditState === 'bypass_protected'
        ? 'Consulta ao histórico de confirmações no banco desativada durante DEV_AUTH_BYPASS.'
        : backupAuditState === 'db_unavailable'
          ? 'PostgreSQL não disponível para consultar o histórico de confirmações de backup (system.backup_confirmed).'
          : 'Nenhum evento "system.backup_confirmed" foi encontrado na tabela audit_logs.',
    nextAction:
      'Executar o procedimento de backup externo no Neon/GCS e registrar a confirmação na trilha de auditoria.',
    requiredVars,
    metrics: baseMetrics,
    canLiveTest: false,
  };
}

export async function runIntegrationDiagnostics(
  options: RunDiagnosticsOptions
): Promise<DiagnosticsReport> {
  const [postgresql, firebaseAuth, gcsStorage, aiApi, backup] = await Promise.all([
    diagnosePostgresql(options),
    diagnoseFirebaseAuth(options),
    diagnoseGoogleCloudStorage(options),
    Promise.resolve(diagnoseAiApi()),
    diagnoseBackup(options),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    liveTested: options.liveTest,
    integrations: [postgresql, firebaseAuth, gcsStorage, aiApi, backup],
  };
}
