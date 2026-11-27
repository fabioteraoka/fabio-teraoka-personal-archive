import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getServerConfig } from '../config/env.ts';
import { getMigrationStatus } from '../database/migrator.ts';
import { isDatabaseConfigured, query } from '../database/pool.ts';
import {
  countActiveAiKeys,
  countPendingAiQueue,
} from '../repositories/aiIngestionRepository.ts';
import {
  getLastBackupRestoreTest,
  getLastCompletedBackupRun,
  listBackupAlerts,
  listBackupRuns,
} from '../repositories/backupRepository.ts';
import { isIndependentBackupDestination } from './backupService.ts';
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
  verifiedByIdToken?: boolean;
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
  const dbConfigured = isDatabaseConfigured();
  const modeLabel = config.databaseUrl
    ? config.databaseUrl.includes('/cloudsql/')
      ? 'Cloud SQL (DATABASE_URL socket)'
      : 'Neon / PostgreSQL (DATABASE_URL)'
    : config.cloudSqlSocketConfigured
      ? 'Cloud SQL Auth Proxy (SQL_HOST)'
      : 'Não configurado';

  const requiredVars = [
    {
      name: 'DATABASE_URL',
      scope: 'server' as const,
      present: Boolean(config.databaseUrl),
      required: !config.cloudSqlSocketConfigured,
    },
    {
      name: 'SQL_HOST',
      scope: 'server' as const,
      present: Boolean(config.sqlHost),
      required: false,
    },
    {
      name: 'SQL_DB_NAME',
      scope: 'server' as const,
      present: Boolean(config.sqlDbName),
      required: false,
    },
    {
      name: 'SQL_USER',
      scope: 'server' as const,
      present: Boolean(config.sqlUser),
      required: false,
    },
    {
      name: 'SQL_PASSWORD',
      scope: 'server' as const,
      present: Boolean(config.sqlPassword),
      required: false,
    },
  ];

  if (!dbConfigured) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL (Neon / Cloud SQL)',
      status: 'not_configured',
      testedAt: null,
      summary:
        'Infraestrutura PostgreSQL ainda não provisionada ou não vinculada ao ambiente (DATABASE_URL e SQL_* ausentes).',
      blocker:
        'Não há falha de conexão: nenhuma instância Neon ou Cloud SQL foi vinculada às variáveis deste servidor.',
      nextAction:
        'Provisionar o banco (ou vincular projeto GCP com Cloud Billing para Cloud SQL) e definir DATABASE_URL ou SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME.',
      requiredVars,
      metrics: [
        { label: 'Infraestrutura', value: 'Não provisionada' },
        { label: 'Modo de conexão', value: modeLabel },
        { label: 'Conexão', value: 'Aguardando provisionamento' },
        { label: 'Migrations aplicadas', value: '—' },
        { label: 'Migrations pendentes', value: '—' },
      ],
      canLiveTest: false,
    };
  }

  if (!shouldRunLiveTest(options, 'postgresql')) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL (Neon / Cloud SQL)',
      status: 'not_tested',
      testedAt: null,
      summary: `${modeLabel} definido no servidor; conexão ativa e migrations ainda não testadas.`,
      blocker: 'A conexão real com o PostgreSQL e o estado das migrations ainda não foram verificados nesta sessão.',
      nextAction: 'Executar o teste de conexão para validar latência, acesso e migrations pendentes.',
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Configurado' },
        { label: 'Modo de conexão', value: modeLabel },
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
      name: 'PostgreSQL (Neon / Cloud SQL)',
      status: 'connected',
      testedAt,
      summary:
        pendingCount > 0
          ? `Conectado via ${modeLabel} (${latencyMs} ms), porém existem ${pendingCount} migration(s) pendente(s).`
          : `Conectado via ${modeLabel} (${latencyMs} ms) com todas as migrations aplicadas.`,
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
        { label: 'Modo de conexão', value: modeLabel },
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
      name: 'PostgreSQL (Neon / Cloud SQL)',
      status: 'error',
      testedAt,
      summary: `${modeLabel} configurado, mas a conexão real com o PostgreSQL falhou.`,
      blocker: sanitizeDatabaseError(err),
      nextAction:
        'Verificar se a instância Neon/Cloud SQL está ativa, se o socket/SSL está correto e se as credenciais configuradas são válidas.',
      requiredVars,
      metrics: [
        { label: 'Configuração', value: 'Configurado' },
        { label: 'Modo de conexão', value: modeLabel },
        { label: 'Conexão', value: 'Erro de conexão' },
        { label: 'Migrations aplicadas', value: '—' },
        { label: 'Migrations pendentes', value: '—' },
      ],
      canLiveTest: true,
    };
  }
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

async function diagnoseFirebaseAuth(options: RunDiagnosticsOptions): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const clientConfigured = config.firebaseClientConfigured;
  const serverConfigured = Boolean(config.firebaseProjectId);
  const adminConfigured = Boolean(config.adminFirebaseUid || config.adminEmail);
  const anyClientVar = Object.values(config.firebaseClientVars).some(Boolean);
  const allScopesConfigured = clientConfigured && serverConfigured && adminConfigured;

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

  const configLayerLabel = allScopesConfigured
    ? 'Completa (Cliente + Servidor + Admin)'
    : anyClientVar || serverConfigured || adminConfigured
      ? 'Parcial (incompleta)'
      : 'Não configurada';

  const authValidationLabel = options.verifiedByIdToken
    ? 'Validada (ID Token Google verificado)'
    : options.isDevBypass
      ? 'Não validada (DEV_AUTH_BYPASS ativo)'
      : 'Não validada (nenhum ID Token testado)';

  const baseMetrics = [
    { label: 'Camada 1 · Configuração', value: configLayerLabel },
    { label: 'Cliente (Web SDK)', value: clientConfigured ? 'Configurado' : anyClientVar ? 'Incompleto' : 'Não configurado' },
    { label: 'Servidor (Admin SDK)', value: serverConfigured ? 'Configurado' : 'Não configurado' },
    { label: 'Administrador autorizado', value: adminLabel },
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
        'Configurar projeto no Firebase Console com provedor Google e definir todas as variáveis de cliente, servidor e administrador.',
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Camada 2 · Conectividade JWKS', value: 'Não testada' },
        { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
      ],
      canLiveTest: false,
    };
  }

  const missingScopes: string[] = [];
  if (!clientConfigured) missingScopes.push('Cliente Web SDK (VITE_FIREBASE_*)');
  if (!serverConfigured) missingScopes.push('Servidor (FIREBASE_PROJECT_ID)');
  if (!adminConfigured) missingScopes.push('Administrador autorizado (ADMIN_EMAIL ou ADMIN_FIREBASE_UID)');

  if (missingScopes.length > 0) {
    let jwksLabel = 'Não testada';
    let testedAt: string | null = null;
    let jwksFailedError: string | undefined;

    if (shouldRunLiveTest(options, 'firebase_auth') && serverConfigured) {
      testedAt = new Date().toISOString();
      const jwkResult = await testFirebaseJwksAndSdk(config.firebaseProjectId!);
      jwksLabel = jwkResult.ok ? `Acessível (${jwkResult.latencyMs} ms)` : 'Erro de acesso';
      if (!jwkResult.ok) jwksFailedError = jwkResult.error;
    }

    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: jwksFailedError ? 'error' : 'configured',
      testedAt,
      summary: `Configuração parcial: faltam definições em ${missingScopes.join(', ')}.`,
      blocker: jwksFailedError
        ? `Configuração parcial (${missingScopes.join('; ')}) e falha ao acessar JWKS: ${jwksFailedError}`
        : `Fluxo de autenticação incompleto. Pendências em: ${missingScopes.join('; ')}.`,
      nextAction: `Definir as variáveis ausentes para ${missingScopes[0]} antes de validar o login Google real.`,
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Camada 2 · Conectividade JWKS', value: jwksLabel },
        { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
      ],
      canLiveTest: serverConfigured,
    };
  }

  if (!shouldRunLiveTest(options, 'firebase_auth')) {
    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'not_tested',
      testedAt: null,
      summary: 'Configuração completa (cliente, servidor e admin); conectividade JWKS e fluxo de token ainda não testados.',
      blocker:
        'A conectividade com o endpoint JWKS e a validação real de ID Token ainda não foram testadas nesta consulta.',
      nextAction:
        'Executar o teste de conectividade e realizar login real com Google (fora do bypass de desenvolvimento).',
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Camada 2 · Conectividade JWKS', value: 'Não testada' },
        { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
      ],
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
      summary: 'Configuração completa, porém falhou a conectividade com o serviço de chaves do Firebase.',
      blocker: check.error ?? 'Falha ao validar conectividade JWKS do Firebase.',
      nextAction:
        'Confirmar o FIREBASE_PROJECT_ID e garantir conectividade HTTPS de saída para www.googleapis.com.',
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Camada 2 · Conectividade JWKS', value: 'Indisponível' },
        { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
      ],
      canLiveTest: true,
    };
  }

  // Não declarar "Conectado" apenas porque Admin SDK inicializou e JWKS respondeu:
  // exige autenticação real validada por ID Token Google nesta sessão.
  if (!options.verifiedByIdToken) {
    return {
      id: 'firebase_auth',
      name: 'Firebase Authentication',
      status: 'configured',
      testedAt,
      summary: `Configuração e conectividade JWKS OK (${check.latencyMs} ms), aguardando validação real por ID Token Google.`,
      blocker: options.isDevBypass
        ? 'Sessão atual está em modo DEV_AUTH_BYPASS; o bypass não valida ID Token nem substitui autenticação real.'
        : 'Nenhum Firebase ID Token assinado pelo Google foi verificado nesta sessão.',
      nextAction:
        'Realizar login Google real (sem DEV_AUTH_BYPASS) para comprovar a verificação ponta a ponta do ID Token no backend.',
      requiredVars,
      metrics: [
        ...baseMetrics,
        { label: 'Camada 2 · Conectividade JWKS', value: `Acessível (${check.latencyMs} ms)` },
        { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
      ],
      canLiveTest: true,
    };
  }

  return {
    id: 'firebase_auth',
    name: 'Firebase Authentication',
    status: 'connected',
    testedAt,
    summary: `Configuração completa, JWKS acessível (${check.latencyMs} ms) e ID Token Google verificado com sucesso no backend.`,
    blocker: null,
    nextAction: null,
    requiredVars,
    metrics: [
      ...baseMetrics,
      { label: 'Camada 2 · Conectividade JWKS', value: `Acessível (${check.latencyMs} ms)` },
      { label: 'Camada 3 · Autenticação real', value: authValidationLabel },
    ],
    canLiveTest: true,
  };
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
      summary:
        'Infraestrutura de armazenamento GCS ainda não provisionada ou não vinculada (GCS_BUCKET_NAME ausente).',
      blocker:
        'Não há erro de permissão ou rede: nenhum bucket privado foi provisionado e vinculado à variável GCS_BUCKET_NAME.',
      nextAction:
        'Provisionar o bucket privado no Google Cloud Storage (mediante projeto GCP com billing) e definir GCS_BUCKET_NAME.',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Infraestrutura / Bucket', value: 'Não provisionado' },
        { label: 'Gravação / Leitura / Limpeza', value: 'Aguardando provisionamento' },
        { label: 'Upload de arquivos', value: 'Aguardando bucket privado' },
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
      summary: 'Bucket definido no servidor; capacidade real de gravação, leitura e remoção ainda não testada.',
      blocker:
        'A permissão real de escrita e leitura no bucket ainda não foi comprovada com arquivo temporário em _diagnostics/.',
      nextAction:
        'Executar o teste real de gravação/leitura/remoção para confirmar a disponibilidade de upload.',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Bucket', value: 'Configurado' },
        { label: 'Gravação / Leitura / Limpeza', value: 'Não testadas' },
        { label: 'Upload de arquivos', value: 'Não confirmado (aguardando teste)' },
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
      summary: 'Falha no teste real de gravação/leitura/integridade no Google Cloud Storage.',
      blocker: [result.error, result.cleanupError].filter(Boolean).join(' · '),
      nextAction:
        'Verificar permissões IAM (Storage Object Admin / Creator + Viewer) no bucket e credenciais GCP no servidor.',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Bucket', value: 'Configurado' },
        { label: 'Gravação em _diagnostics/', value: result.writeOk ? 'OK' : 'Falhou' },
        { label: 'Leitura e SHA-256', value: result.readOk && result.integrityOk ? 'OK' : 'Falhou' },
        {
          label: 'Limpeza temporária',
          value: result.writeOk ? (result.cleanupOk ? 'Removido' : 'Falhou') : 'N/A',
        },
        { label: 'Upload de arquivos', value: 'Indisponível' },
      ],
      canLiveTest: true,
    };
  }

  if (!result.cleanupOk) {
    return {
      id: 'gcs_storage',
      name: 'Google Cloud Storage',
      status: 'error',
      testedAt,
      summary:
        'Gravação e leitura confirmadas no GCS, porém houve falha ao remover o arquivo temporário de diagnóstico.',
      blocker:
        result.cleanupError ??
        'Não foi possível excluir o objeto temporário na pasta _diagnostics/.',
      nextAction:
        'Conceder permissão de exclusão (storage.objects.delete) à conta de serviço e remover manualmente o arquivo temporário em _diagnostics/.',
      requiredVars,
      metrics: [
        { label: 'Driver', value: config.storageDriver.toUpperCase() },
        { label: 'Gravação em _diagnostics/', value: 'Confirmada' },
        { label: 'Leitura e SHA-256', value: 'Confirmada' },
        { label: 'Limpeza temporária', value: 'Falhou (objeto residual)' },
        { label: 'Upload de arquivos', value: 'Gravação OK · Limpeza com erro' },
        { label: 'Latência total', value: `${result.latencyMs ?? 0} ms` },
      ],
      canLiveTest: true,
    };
  }

  return {
    id: 'gcs_storage',
    name: 'Google Cloud Storage',
    status: 'connected',
    testedAt,
    summary: `Gravação, leitura com SHA-256 e remoção temporária em _diagnostics/ confirmadas (${result.latencyMs ?? 0} ms).`,
    blocker: null,
    nextAction: null,
    requiredVars,
    metrics: [
      { label: 'Driver', value: config.storageDriver.toUpperCase() },
      { label: 'Gravação em _diagnostics/', value: 'Confirmada' },
      { label: 'Leitura e SHA-256', value: 'Confirmada' },
      { label: 'Limpeza temporária', value: 'Removido com sucesso' },
      { label: 'Upload de arquivos', value: 'Disponível (gravação verificada)' },
      { label: 'Latência total', value: `${result.latencyMs ?? 0} ms` },
    ],
    canLiveTest: true,
  };
}

async function diagnoseAiIngestionApi(
  options: RunDiagnosticsOptions
): Promise<IntegrationDiagnostic> {
  const config = getServerConfig();
  const dbReady = isDatabaseConfigured();
  const requiredVars = [
    {
      name: 'DATABASE_URL',
      scope: 'server' as const,
      present: dbReady,
      required: true,
    },
    {
      name: 'GEMINI_API_KEY',
      scope: 'server' as const,
      present: config.geminiApiKeyConfigured,
      required: false,
    },
  ];

  const geminiCallsNote = config.geminiApiKeyConfigured
    ? 'Chave presente (proxy /api/ai/* não implementado)'
    : 'Não configurada (Fase 2)';

  if (!dbReady) {
    return {
      id: 'ai_api',
      name: 'API de Entrada para Outras IAs',
      status: 'not_configured',
      testedAt: null,
      summary:
        'Endpoint de ingestão /api/integrations/ai/ingest implementado, aguardando PostgreSQL para chaves revogáveis e fila de revisão.',
      blocker:
        'DATABASE_URL não está configurada; não é possível emitir credenciais individuais nem persistir a fila de revisão.',
      nextAction:
        'Conectar o PostgreSQL/Neon e aplicar a migration 003 para emitir chaves individuais por origem (ChatGPT, Gemini, Grok, Claude).',
      requiredVars,
      metrics: [
        { label: 'Endpoint de ingestão', value: 'POST /api/integrations/ai/ingest (implementado)' },
        { label: 'Credenciais individuais', value: 'Requer PostgreSQL' },
        { label: 'Fila de quarentena', value: 'Requer PostgreSQL' },
        { label: 'Chamadas ao Gemini (saída)', value: geminiCallsNote },
      ],
      canLiveTest: false,
    };
  }

  if (options.isDevBypass) {
    return {
      id: 'ai_api',
      name: 'API de Entrada para Outras IAs',
      status: 'configured',
      testedAt: null,
      summary:
        'Endpoint de ingestão ativo com validação, escopos, idempotência e quarentena (consulta de chaves ocultada no modo bypass).',
      blocker:
        'A listagem de credenciais ativas e itens pendentes na fila exige sessão autenticada via Firebase (DEV_AUTH_BYPASS ativo).',
      nextAction:
        'Autenticar-se como proprietário para gerenciar chaves individuais e revisar itens enviados por outras IAs.',
      requiredVars,
      metrics: [
        { label: 'Endpoint de ingestão', value: 'POST /api/integrations/ai/ingest' },
        { label: 'Chaves ativas', value: 'Ocultado em modo bypass' },
        { label: 'Fila pendente de aprovação', value: 'Ocultado em modo bypass' },
        { label: 'Chamadas ao Gemini (saída)', value: geminiCallsNote },
      ],
      canLiveTest: false,
    };
  }

  try {
    const [activeKeys, pendingQueue] = await Promise.all([
      countActiveAiKeys(),
      countPendingAiQueue(),
    ]);

    if (activeKeys === 0) {
      return {
        id: 'ai_api',
        name: 'API de Entrada para Outras IAs',
        status: 'configured',
        testedAt: new Date().toISOString(),
        summary:
          'Endpoint /api/integrations/ai/ingest operacional, porém nenhuma chave individual ativa foi emitida ainda.',
        blocker:
          'Nenhuma credencial individual (ftia_*) foi criada para sistemas externos autenticarem no endpoint de ingestão.',
        nextAction:
          'Gerar uma chave individual com escopo e origem na aba "API de ingestão de IAs".',
        requiredVars,
        metrics: [
          { label: 'Endpoint de ingestão', value: 'Disponível (POST /api/integrations/ai/ingest)' },
          { label: 'Chaves ativas', value: '0' },
          { label: 'Fila pendente de aprovação', value: String(pendingQueue) },
          { label: 'Chamadas ao Gemini (saída)', value: geminiCallsNote },
        ],
        canLiveTest: true,
      };
    }

    return {
      id: 'ai_api',
      name: 'API de Entrada para Outras IAs',
      status: 'connected',
      testedAt: new Date().toISOString(),
      summary: `Endpoint de ingestão ativo com ${activeKeys} chave(s) revogável(is) e ${pendingQueue} item(ns) aguardando aprovação do proprietário.`,
      blocker: null,
      nextAction:
        pendingQueue > 0
          ? `Revisar e aprovar/rejeitar ${pendingQueue} item(ns) na fila de ingestão.`
          : null,
      requiredVars,
      metrics: [
        { label: 'Endpoint de ingestão', value: 'Disponível (POST /api/integrations/ai/ingest)' },
        { label: 'Chaves ativas', value: String(activeKeys) },
        { label: 'Fila pendente de aprovação', value: String(pendingQueue) },
        { label: 'Chamadas ao Gemini (saída)', value: geminiCallsNote },
      ],
      canLiveTest: true,
    };
  } catch (err) {
    return {
      id: 'ai_api',
      name: 'API de Entrada para Outras IAs',
      status: 'error',
      testedAt: new Date().toISOString(),
      summary: 'Não foi possível consultar as tabelas de credenciais e fila de ingestão no PostgreSQL.',
      blocker: sanitizeDatabaseError(err),
      nextAction:
        'Verificar conexão com o PostgreSQL e executar a migration 003 (ai_integration_keys e ai_ingestion_queue).',
      requiredVars,
      metrics: [
        { label: 'Endpoint de ingestão', value: 'POST /api/integrations/ai/ingest' },
        { label: 'Chaves ativas', value: 'Erro de consulta' },
        { label: 'Fila pendente de aprovação', value: 'Erro de consulta' },
        { label: 'Chamadas ao Gemini (saída)', value: geminiCallsNote },
      ],
      canLiveTest: true,
    };
  }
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
    {
      name: 'BACKUP_RETENTION_DAYS',
      scope: 'server' as const,
      present: Boolean(process.env.BACKUP_RETENTION_DAYS?.trim()),
      required: false,
    },
    {
      name: 'BACKUP_VERSIONING_ENABLED',
      scope: 'server' as const,
      present: config.backupVersioningEnabled,
      required: false,
    },
    {
      name: 'BACKUP_RUNNER_TOKEN',
      scope: 'server' as const,
      present: config.backupRunnerTokenConfigured,
      required: true,
    },
  ];

  const destinationRaw = process.env.BACKUP_DESTINATION?.trim() ?? null;
  const independentDest = destinationRaw
    ? isIndependentBackupDestination(destinationRaw, config.gcsBucketName)
    : true;

  if (!config.backupEnabled && !config.backupDestinationConfigured) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'not_configured',
      testedAt: null,
      summary:
        'Apenas o endpoint receptor de relatórios existe no backend; executor externo, agendamento e política de backup não estão configurados.',
      blocker:
        'BACKUP_ENABLED, BACKUP_DESTINATION (destino independente), executor externo (pg_dump + rsync GCS) e agendamento ainda não estão configurados.',
      nextAction:
        'Configurar bucket/repositório independente, definir BACKUP_ENABLED=true, BACKUP_DESTINATION, BACKUP_RUNNER_TOKEN e implantar o executor agendado externo.',
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Receptor implementado (não executa backup)' },
        { label: 'Executor externo e agendamento', value: 'Não configurados' },
        { label: 'Execução efetiva', value: 'Nenhuma execução confirmada' },
        { label: 'Restauração comprovada', value: 'Nenhum teste comprovado' },
      ],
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
      summary: `Configuração parcial (falta ${missing}); executor externo e agendamento ainda precisam ser configurados.`,
      blocker: `Variável obrigatória ausente (${missing}) e ausência de execução efetiva por executor externo agendado.`,
      nextAction: `Definir ${missing} e BACKUP_RUNNER_TOKEN, configurar o job agendado (PostgreSQL + GCS) e comprovar uma restauração isolada.`,
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Receptor implementado (não executa backup)' },
        { label: 'Executor externo e agendamento', value: 'Pendentes de configuração externa' },
        { label: 'Execução efetiva', value: 'Configuração incompleta' },
        { label: 'Restauração comprovada', value: 'Não verificada' },
      ],
      canLiveTest: false,
    };
  }

  if (!independentDest) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'error',
      testedAt: new Date().toISOString(),
      summary: 'Conflito crítico: destino de backup aponta para o mesmo bucket primário do GCS.',
      blocker:
        'BACKUP_DESTINATION coincide com o bucket primário GCS_BUCKET_NAME, violando o isolamento de falhas.',
      nextAction:
        'Alterar BACKUP_DESTINATION para um bucket e/ou região independente do armazenamento primário.',
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Receptor implementado' },
        { label: 'Destino independente', value: 'Conflito com bucket primário' },
        { label: 'Execução efetiva', value: 'Inválida (destino não independente)' },
        { label: 'Restauração comprovada', value: 'Bloqueada' },
      ],
      canLiveTest: false,
    };
  }

  if (options.isDevBypass) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'configured',
      testedAt: null,
      summary:
        'Variáveis de política definidas, mas executor externo e agendamento precisam ser verificados com autenticação real (endpoint receptor não comprova operação).',
      blocker:
        'Consulta às execuções efetivas (backup_runs), comprovações de restauração e alertas exige autenticação Google via Firebase.',
      nextAction:
        'Autenticar-se via Google, configurar o executor externo agendado e validar um ciclo completo de backup e restauração.',
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Receptor implementado (não operacional sozinho)' },
        { label: 'Executor externo e agendamento', value: 'Pendentes de verificação externa' },
        { label: 'Execução efetiva', value: 'Ocultada em modo bypass' },
        { label: 'Restauração comprovada', value: 'Ocultada em modo bypass' },
      ],
      canLiveTest: false,
    };
  }

  if (!isDatabaseConfigured()) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'error',
      testedAt: null,
      summary:
        'Política configurada, mas PostgreSQL não está conectado para distinguir execuções efetivas de restaurações comprovadas.',
      blocker:
        'Sem PostgreSQL conectado não há registro persistido de execuções efetivas nem de restaurações isoladas.',
      nextAction: 'Conectar DATABASE_URL, aplicar a migration 003 e configurar o executor externo agendado.',
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Indisponível sem PostgreSQL' },
        { label: 'Executor externo e agendamento', value: 'Pendentes de configuração externa' },
        { label: 'Execução efetiva', value: 'Indisponível' },
        { label: 'Restauração comprovada', value: 'Indisponível' },
      ],
      canLiveTest: false,
    };
  }

  try {
    const [lastCompleted, lastRestoreTest, openAlerts, recentRuns] = await Promise.all([
      getLastCompletedBackupRun(),
      getLastBackupRestoreTest(),
      listBackupAlerts(false),
      listBackupRuns(10),
    ]);

    const latestRun = recentRuns[0] ?? null;
    const hasScheduledRun = recentRuns.some(
      (run) =>
        run.trigger_type === 'scheduled' &&
        (run.status === 'completed' || run.status === 'verified')
    );
    const hasExternalRun = recentRuns.some(
      (run) =>
        (run.trigger_type === 'external_runner' || run.trigger_type === 'scheduled') &&
        (run.status === 'completed' || run.status === 'verified')
    );

    const nowMs = Date.now();
    const ageHours = lastCompleted?.completed_at
      ? (nowMs - new Date(lastCompleted.completed_at).getTime()) / (1000 * 60 * 60)
      : null;
    const rpoExceeded = ageHours !== null && ageHours > config.backupMaxAgeHours;

    const lastCompletedText = lastCompleted?.completed_at
      ? `${formatDateTimePtBr(lastCompleted.completed_at)} (${lastCompleted.backup_scope} · ${lastCompleted.trigger_type})`
      : 'Nenhuma execução efetiva confirmada';

    const lastRestoreText = lastRestoreTest
      ? `${formatDateTimePtBr(lastRestoreTest.tested_at)} · ${
          lastRestoreTest.status === 'passed' && lastRestoreTest.integrity_verified
            ? 'Comprovada com integridade'
            : 'Falhou ou sem integridade'
        }`
      : 'Nenhuma restauração comprovada';

    const runnerLabel = hasScheduledRun
      ? 'Ativo (agendado reportado)'
      : hasExternalRun
        ? 'Execução externa manual (agendamento pendente)'
        : 'Pendente (executor externo e agendamento não configurados)';

    const metrics = [
      { label: 'Registro de backup (endpoint)', value: 'Receptor disponível (/api/integrations/backup/report)' },
      { label: 'Executor externo e agendamento', value: runnerLabel },
      { label: 'Execução efetiva', value: lastCompletedText },
      { label: 'Restauração comprovada', value: lastRestoreText },
      {
        label: 'Retenção / Versionamento',
        value: `${config.backupRetentionDays}d · ${config.backupVersioningEnabled ? 'Ativo' : 'Desativado'}`,
      },
      { label: 'Alertas abertos', value: String(openAlerts.length) },
    ];

    if (
      openAlerts.length > 0 ||
      latestRun?.status === 'failed' ||
      lastRestoreTest?.status === 'failed' ||
      rpoExceeded
    ) {
      const reasons: string[] = [];
      if (openAlerts.length > 0) reasons.push(`${openAlerts.length} alerta(s) aberto(s): ${openAlerts[0].message}`);
      if (latestRun?.status === 'failed') reasons.push('Última execução de backup falhou.');
      if (lastRestoreTest?.status === 'failed') reasons.push('Último teste de restauração isolada falhou.');
      if (rpoExceeded) reasons.push(`RPO excedido (> ${config.backupMaxAgeHours}h desde a última execução efetiva).`);

      return {
        id: 'backup',
        name: 'Backup',
        status: 'error',
        testedAt: new Date().toISOString(),
        summary: 'Pendência crítica ou falha ativa entre execução efetiva e restauração isolada.',
        blocker: reasons.join(' '),
        nextAction:
          'Corrigir alertas na aba "Backup e restauração", executar novo backup externo com manifest SHA-256 e comprovar restauração isolada.',
        requiredVars,
        metrics,
        canLiveTest: true,
      };
    }

    if (!lastCompleted || !hasExternalRun) {
      return {
        id: 'backup',
        name: 'Backup',
        status: 'not_tested',
        testedAt: new Date().toISOString(),
        summary:
          'Endpoint de registro pronto, mas o executor externo e o agendamento ainda precisam ser configurados e executados.',
        blocker:
          'Nenhuma execução efetiva de backup gerada por executor externo (pg_dump + rsync GCS) com manifest_sha256 foi confirmada.',
        nextAction:
          'Configurar o executor externo e o agendador (Cloud Scheduler / cron), definir BACKUP_RUNNER_TOKEN e concluir a primeira execução efetiva.',
        requiredVars,
        metrics,
        canLiveTest: true,
      };
    }

    if (!hasScheduledRun) {
      return {
        id: 'backup',
        name: 'Backup',
        status: 'configured',
        testedAt: new Date().toISOString(),
        summary:
          'Execução efetiva pontual registrada, porém o agendamento automático periódico ainda não foi comprovado.',
        blocker:
          'Ainda não há execução recorrente (trigger_type=scheduled) comprovando o funcionamento automático do agendador externo.',
        nextAction:
          'Configurar o agendamento automático externo (Cloud Scheduler) e confirmar a execução periódica + teste de restauração isolada.',
        requiredVars,
        metrics,
        canLiveTest: true,
      };
    }

    if (
      !lastRestoreTest ||
      lastRestoreTest.status !== 'passed' ||
      !lastRestoreTest.integrity_verified
    ) {
      return {
        id: 'backup',
        name: 'Backup',
        status: 'configured',
        testedAt: new Date().toISOString(),
        summary: `Execução efetiva concluída em ${formatDateTimePtBr(lastCompleted.completed_at!)}, mas ainda sem restauração comprovada em ambiente isolado.`,
        blocker:
          'Ter um arquivo de backup registrado não comprova recuperação: falta teste de restauração aprovado com integridade verificada.',
        nextAction:
          'Executar restauração real do PostgreSQL e dos objetos do GCS em ambiente isolado e registrar a comprovação.',
        requiredVars,
        metrics,
        canLiveTest: true,
      };
    }

    return {
      id: 'backup',
      name: 'Backup',
      status: 'connected',
      testedAt: new Date().toISOString(),
      summary: `Execução efetiva agendada dentro do RPO (${config.backupMaxAgeHours}h), integridade SHA-256 e restauração isolada comprovadas.`,
      blocker: null,
      nextAction: null,
      requiredVars,
      metrics,
      canLiveTest: true,
    };
  } catch (err) {
    return {
      id: 'backup',
      name: 'Backup',
      status: 'error',
      testedAt: new Date().toISOString(),
      summary: 'Erro ao consultar registros de backup no PostgreSQL.',
      blocker: sanitizeDatabaseError(err),
      nextAction: 'Executar a migration 003 (backup_runs, backup_restore_tests e backup_alerts).',
      requiredVars,
      metrics: [
        { label: 'Registro de backup (endpoint)', value: 'Erro de consulta' },
        { label: 'Executor externo e agendamento', value: 'Pendentes de verificação' },
        { label: 'Execução efetiva', value: 'Erro de consulta' },
      ],
      canLiveTest: true,
    };
  }
}

export async function runIntegrationDiagnostics(
  options: RunDiagnosticsOptions
): Promise<DiagnosticsReport> {
  const [postgresql, firebaseAuth, gcsStorage, aiApi, backup] = await Promise.all([
    diagnosePostgresql(options),
    diagnoseFirebaseAuth(options),
    diagnoseGoogleCloudStorage(options),
    diagnoseAiIngestionApi(options),
    diagnoseBackup(options),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    liveTested: options.liveTest,
    integrations: [postgresql, firebaseAuth, gcsStorage, aiApi, backup],
  };
}
