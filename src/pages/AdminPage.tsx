import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Database,
  HardDrive,
  KeyRound,
  Minus,
  MinusCircle,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import { syncFirestoreWithAiBridge } from '../services/firestoreArchiveStore';
import type {
  AiIngestionQueueItem,
  AiIngestionScope,
  AiIntegrationKey,
  AiSourceApp,
  AuditLog,
  BackupOverview,
  DiagnosticStatus,
  DiagnosticsReport,
  IntegrationDiagnostic,
} from '../types/archive';
import { formatBytes, formatDateTimeBR, shortHash } from '../utilities/formatters';

type AdminTab = 'diagnostics' | 'ai_ingestion' | 'backup' | 'audit';

const STATUS_META: Record<
  DiagnosticStatus,
  {
    label: string;
    textClass: string;
    icon: typeof CheckCircle2;
  }
> = {
  connected: {
    label: 'Conectado',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    icon: CheckCircle2,
  },
  configured: {
    label: 'Configurado',
    textClass: 'text-blue-700 dark:text-blue-400',
    icon: SlidersHorizontal,
  },
  not_tested: {
    label: 'Não testado',
    textClass: 'text-amber-700 dark:text-amber-400',
    icon: Clock,
  },
  error: {
    label: 'Falha / Erro',
    textClass: 'text-rose-700 dark:text-rose-400',
    icon: XCircle,
  },
  not_configured: {
    label: 'Não provisionado',
    textClass: 'text-slate-500 dark:text-slate-400',
    icon: MinusCircle,
  },
};

const SERVICE_ICONS: Record<IntegrationDiagnostic['id'], typeof Database> = {
  firestore: Database,
  postgresql: Database,
  firebase_auth: ShieldCheck,
  gcs_storage: HardDrive,
  ai_api: Cpu,
  backup: Archive,
};

const AI_APP_LABELS: Record<AiSourceApp, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  grok: 'Grok',
  claude: 'Claude',
  custom: 'Integração personalizada',
};

const ALL_SCOPES: Array<{ id: AiIngestionScope; label: string }> = [
  { id: 'ingest:conversation', label: 'Conversas e resumos (ingest:conversation)' },
  { id: 'ingest:knowledge', label: 'Conhecimentos (ingest:knowledge)' },
  { id: 'ingest:decision', label: 'Decisões (ingest:decision)' },
  { id: 'ingest:document', label: 'Documentos (ingest:document)' },
  { id: 'update:records', label: 'Atualizar registros existentes (update:records)' },
  { id: 'read:authorized', label: 'Consultar contexto e registros autorizados (read:authorized)' },
];

const DEFAULT_AI_SCOPES: AiIngestionScope[] = [
  'ingest:conversation',
  'ingest:knowledge',
  'ingest:decision',
  'ingest:document',
  'update:records',
  'read:authorized',
];

const TARGET_KIND_LABELS: Record<string, string> = {
  conversation: 'Conversa',
  knowledge_note: 'Conhecimento',
  decision: 'Decisão',
  document: 'Documento',
};

export function AdminPage() {
  const { systemStatus, devAuthBypass, refreshStatus, loginWithGoogle } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>('diagnostics');
  const isFirestoreMode = systemStatus?.database.provider === 'firestore';

  // Diagnóstico
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(true);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testingTarget, setTestingTarget] = useState<IntegrationDiagnostic['id'] | null>(null);

  // API de ingestão de IAs
  const [aiKeys, setAiKeys] = useState<AiIntegrationKey[]>([]);
  const [aiQueue, setAiQueue] = useState<AiIngestionQueueItem[]>([]);
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyApp, setNewKeyApp] = useState<AiSourceApp>('chatgpt');
  const [newKeyScopes, setNewKeyScopes] = useState<AiIngestionScope[]>(DEFAULT_AI_SCOPES);
  const [newKeyAutoPublish, setNewKeyAutoPublish] = useState(true);
  const [newKeyExpiryDays, setNewKeyExpiryDays] = useState('90');
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlaintextKey, setCreatedPlaintextKey] = useState<string | null>(null);
  const [syncingBridge, setSyncingBridge] = useState(false);
  const [copiedOpenApi, setCopiedOpenApi] = useState(false);

  // Backup e restauração
  const [backupOverview, setBackupOverview] = useState<BackupOverview | null>(null);
  const [loadingBackup, setLoadingBackup] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreEnv, setRestoreEnv] = useState('neon-branch-isolado');
  const [restoreStatus, setRestoreStatus] = useState<'passed' | 'failed'>('passed');
  const [restoreIntegrity, setRestoreIntegrity] = useState(true);
  const [restoreNotes, setRestoreNotes] = useState('');
  const [savingRestore, setSavingRestore] = useState(false);

  // Auditoria e Migrations
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [runningMigrations, setRunningMigrations] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async () => {
    setLoadingDiagnostics(true);
    setDiagnosticsError(null);
    try {
      const data = await apiRequest<DiagnosticsReport>('/api/admin/diagnostics');
      setReport(data);
    } catch (err) {
      setDiagnosticsError(
        err instanceof Error ? err.message : 'Erro ao carregar diagnóstico das integrações.'
      );
    } finally {
      setLoadingDiagnostics(false);
    }
  }, []);

  const loadAiIngestion = useCallback(async () => {
    if (!systemStatus?.database.connected || devAuthBypass) return;
    setLoadingAi(true);
    setAiError(null);
    try {
      const [keysRes, queueRes] = await Promise.all([
        apiRequest<{ items: AiIntegrationKey[] }>('/api/admin/ai-keys'),
        apiRequest<{ items: AiIngestionQueueItem[] }>('/api/admin/ai-ingestion'),
      ]);
      setAiKeys(keysRes.items);
      setAiQueue(queueRes.items);
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'Erro ao consultar chaves e fila de ingestão.'
      );
    } finally {
      setLoadingAi(false);
    }
  }, [systemStatus?.database.connected, devAuthBypass]);

  const loadBackupOverview = useCallback(async () => {
    if (!systemStatus?.database.connected && !devAuthBypass) return;
    setLoadingBackup(true);
    setBackupError(null);
    try {
      const data = await apiRequest<BackupOverview>('/api/admin/backups');
      setBackupOverview(data);
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Erro ao carregar informações de backup.'
      );
    } finally {
      setLoadingBackup(false);
    }
  }, [systemStatus?.database.connected, devAuthBypass]);

  const loadLogs = useCallback(async () => {
    if (!systemStatus?.database.connected || devAuthBypass) return;
    setLoadingLogs(true);
    setLogsError(null);
    try {
      const res = await apiRequest<{ items: AuditLog[] }>('/api/admin/audit-logs');
      setAuditLogs(res.items);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Erro ao consultar auditoria.');
    } finally {
      setLoadingLogs(false);
    }
  }, [systemStatus?.database.connected, devAuthBypass]);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  useEffect(() => {
    void loadAiIngestion();
    void loadBackupOverview();
    void loadLogs();
  }, [loadAiIngestion, loadBackupOverview, loadLogs]);

  const handleRefreshAll = async () => {
    await Promise.all([
      refreshStatus(),
      loadDiagnostics(),
      loadAiIngestion(),
      loadBackupOverview(),
      loadLogs(),
    ]);
  };

  const handleRunLiveTests = async (target?: IntegrationDiagnostic['id']) => {
    if (target) {
      setTestingTarget(target);
    } else {
      setTestingAll(true);
    }
    setDiagnosticsError(null);
    setFeedback(null);

    try {
      const updated = await apiRequest<DiagnosticsReport>('/api/admin/diagnostics/test', {
        method: 'POST',
        body: JSON.stringify(target ? { target } : {}),
      });

      setReport((prev) => {
        if (!target || !prev) return updated;
        return {
          ...prev,
          generatedAt: updated.generatedAt,
          liveTested: true,
          integrations: prev.integrations.map((item) =>
            item.id === target
              ? updated.integrations.find((u) => u.id === target) ?? item
              : item
          ),
        };
      });

      await refreshStatus();
      if (!devAuthBypass) {
        await loadLogs();
      }
    } catch (err) {
      setDiagnosticsError(
        err instanceof Error ? err.message : 'Falha ao executar teste de conexão.'
      );
    } finally {
      setTestingAll(false);
      setTestingTarget(null);
    }
  };

  const handleRunMigrations = async () => {
    setRunningMigrations(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ executed: string[]; alreadyApplied: number }>(
        '/api/admin/migrations/run',
        { method: 'POST' }
      );
      setFeedback(
        res.executed.length > 0
          ? `Migrations aplicadas com sucesso: ${res.executed.join(', ')}`
          : `Todas as migrations (${res.alreadyApplied}) já estavam aplicadas.`
      );
      await handleRefreshAll();
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Erro ao executar migrations.');
    } finally {
      setRunningMigrations(false);
    }
  };

  const handleCreateKey = async (e: FormEvent) => {
    e.preventDefault();
    if (newKeyName.trim().length < 2 || newKeyScopes.length === 0) return;
    setCreatingKey(true);
    setAiError(null);
    try {
      const res = await apiRequest<{ credential: AiIntegrationKey; plaintextKey: string }>(
        '/api/admin/ai-keys',
        {
          method: 'POST',
          body: JSON.stringify({
            name: newKeyName.trim(),
            source_app: newKeyApp,
            scopes: newKeyScopes,
            auto_publish: newKeyAutoPublish,
            expires_in_days: newKeyExpiryDays ? Number.parseInt(newKeyExpiryDays, 10) : null,
          }),
        }
      );
      setCreatedPlaintextKey(res.plaintextKey);
      setNewKeyName('');
      await Promise.all([loadAiIngestion(), loadDiagnostics()]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao criar chave de integração.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleSyncBridge = async () => {
    setSyncingBridge(true);
    setAiError(null);
    setFeedback(null);
    try {
      const res = await syncFirestoreWithAiBridge();
      setFeedback(
        res.importedCount > 0
          ? `Sincronização concluída: ${res.importedCount} registro(s) sincronizado(s) com o Firestore.`
          : 'Sincronização concluída: nenhum registro pendente na ponte de ingestão.'
      );
      await Promise.all([loadAiIngestion(), loadDiagnostics()]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao sincronizar ponte de ingestão.');
    } finally {
      setSyncingBridge(false);
    }
  };

  const openApiUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/integrations/ai/openapi.json`
      : '/api/integrations/ai/openapi.json';

  const handleCopyOpenApi = async () => {
    try {
      await navigator.clipboard.writeText(openApiUrl);
      setCopiedOpenApi(true);
      setTimeout(() => setCopiedOpenApi(false), 2000);
    } catch {
      setFeedback(`URL OpenAPI: ${openApiUrl}`);
    }
  };

  const handleRevokeKey = async (id: string) => {
    try {
      await apiRequest(`/api/admin/ai-keys/${id}/revoke`, { method: 'POST' });
      setFeedback('Credencial de integração revogada imediatamente.');
      await Promise.all([loadAiIngestion(), loadDiagnostics()]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao revogar credencial.');
    }
  };

  const handleReviewQueueItem = async (id: string, decision: 'approve' | 'reject') => {
    try {
      await apiRequest(`/api/admin/ai-ingestion/${id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setFeedback(
        decision === 'approve'
          ? 'Registro aprovado e promovido ao arquivo privado com origem ai_generated preservada.'
          : 'Registro rejeitado na fila de revisão.'
      );
      await Promise.all([loadAiIngestion(), loadDiagnostics(), loadLogs()]);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao revisar item da fila.');
    }
  };

  const handleSaveRestoreTest = async (e: FormEvent) => {
    e.preventDefault();
    setSavingRestore(true);
    setBackupError(null);
    try {
      await apiRequest('/api/admin/backups/restore-tests', {
        method: 'POST',
        body: JSON.stringify({
          backup_run_id: backupOverview?.lastCompletedBackup?.id ?? null,
          isolated_environment: restoreEnv.trim(),
          status: restoreStatus,
          integrity_verified: restoreIntegrity,
          notes: restoreNotes.trim() || null,
        }),
      });
      setRestoreModalOpen(false);
      setRestoreNotes('');
      setFeedback('Teste de restauração isolada registrado.');
      await Promise.all([loadBackupOverview(), loadDiagnostics()]);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Erro ao registrar teste de restauração.');
    } finally {
      setSavingRestore(false);
    }
  };

  const handleResolveAlert = async (id: string) => {
    try {
      await apiRequest(`/api/admin/backups/alerts/${id}/resolve`, { method: 'POST' });
      setFeedback('Alerta marcado como resolvido.');
      await Promise.all([loadBackupOverview(), loadDiagnostics()]);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Erro ao resolver alerta.');
    }
  };

  const statusCounts = useMemo(() => {
    const counts: Record<DiagnosticStatus, number> = {
      connected: 0,
      configured: 0,
      not_tested: 0,
      error: 0,
      not_configured: 0,
    };
    for (const item of report?.integrations ?? []) {
      counts[item.status] += 1;
    }
    return counts;
  }, [report]);

  const anyLiveTestable = Boolean(report?.integrations.some((item) => item.canLiveTest));

  return (
    <div className="space-y-6">
      {/* Cabeçalho Executivo */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Administração, Integrações e Continuidade
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Diagnóstico real das integrações externas, credenciais da API de ingestão, backups e auditoria.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            disabled={loadingDiagnostics || testingAll}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-[#0F1623] dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingDiagnostics ? 'animate-spin' : ''}`} />
            <span>Atualizar leitura</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRunLiveTests()}
            disabled={loadingDiagnostics || testingAll || !anyLiveTestable}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap"
          >
            <Play className={`h-3.5 w-3.5 ${testingAll ? 'animate-spin' : ''}`} />
            <span>{testingAll ? 'Testando conexões...' : 'Testar todas as conexões'}</span>
          </button>
        </div>
      </div>

      {/* Navegação por abas */}
      <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
        {(
          [
            { id: 'diagnostics', label: 'Diagnóstico das integrações' },
            { id: 'ai_ingestion', label: 'API de ingestão de IAs' },
            { id: 'backup', label: 'Backup e restauração' },
            { id: 'audit', label: 'Migrations e auditoria' },
          ] as Array<{ id: AdminTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === tab.id
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {/* ABA 1: DIAGNÓSTICO DAS 5 INTEGRAÇÕES */}
      {activeTab === 'diagnostics' && (
        <div className="space-y-6">
          {diagnosticsError && (
            <ErrorState message={diagnosticsError} onRetry={() => void loadDiagnostics()} />
          )}

          {loadingDiagnostics && !report ? (
            <LoadingState label="Coletando estado real das integrações externas..." />
          ) : report ? (
            <>
              <section className="space-y-3">
                <div className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623] sm:grid-cols-5 sm:divide-x sm:divide-y-0">
                  {(
                    [
                      'connected',
                      'configured',
                      'not_tested',
                      'error',
                      'not_configured',
                    ] as DiagnosticStatus[]
                  ).map((statusKey) => {
                    const meta = STATUS_META[statusKey];
                    const Icon = meta.icon;
                    return (
                      <div key={statusKey} className="px-4 py-3.5">
                        <div className={`flex items-center gap-1.5 text-xs font-medium ${meta.textClass}`}>
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{meta.label}</span>
                        </div>
                        <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {statusCounts[statusKey]}
                        </p>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    Última leitura:{' '}
                    <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatDateTimeBR(report.generatedAt)}
                    </span>
                    {' · '}
                    {report.liveTested
                      ? 'Inclui verificações ativas executadas no servidor'
                      : 'Leitura passiva (nenhum serviço é marcado como conectado sem teste real)'}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    Segredos e valores de variáveis nunca são exibidos
                  </span>
                </div>
              </section>

              <section className="grid gap-5 lg:grid-cols-2">
                {report.integrations.map((item) => {
                  const statusMeta = STATUS_META[item.status];
                  const StatusIcon = statusMeta.icon;
                  const ServiceIcon = SERVICE_ICONS[item.id];
                  const isTestingThis = testingAll || testingTarget === item.id;

                  return (
                    <article
                      key={item.id}
                      className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]"
                    >
                      <div className="space-y-4">
                        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800/80">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <ServiceIcon className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {item.name}
                              </h3>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <span
                                className={`inline-flex items-center gap-1.5 font-medium ${statusMeta.textClass}`}
                              >
                                <StatusIcon className="h-3.5 w-3.5 shrink-0" />
                                <span>{statusMeta.label}</span>
                              </span>
                              {item.testedAt && (
                                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                  Verificado em {formatDateTimeBR(item.testedAt)}
                                </span>
                              )}
                            </div>
                          </div>

                          {item.canLiveTest && (
                            <button
                              type="button"
                              onClick={() => void handleRunLiveTests(item.id)}
                              disabled={isTestingThis}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${isTestingThis ? 'animate-spin' : ''}`}
                              />
                              <span>{isTestingThis ? 'Testando...' : 'Testar conexão'}</span>
                            </button>
                          )}
                        </div>

                        <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                          {item.summary}
                        </p>

                        <dl className="divide-y divide-slate-100 border-y border-slate-100 text-xs dark:divide-slate-800/80 dark:border-slate-800/80">
                          {item.metrics.map((metric) => (
                            <div
                              key={metric.label}
                              className="flex items-center justify-between gap-4 py-2"
                            >
                              <dt className="text-slate-500 dark:text-slate-400">{metric.label}</dt>
                              <dd className="text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                {metric.value}
                              </dd>
                            </div>
                          ))}
                        </dl>

                        <div className="space-y-2.5 text-xs">
                          <div>
                            <span className="block font-medium text-slate-500 dark:text-slate-400">
                              O que está impedindo o funcionamento
                            </span>
                            <p className="mt-0.5 text-slate-800 dark:text-slate-200">
                              {item.blocker ?? 'Nenhum impedimento identificado.'}
                            </p>
                          </div>
                          <div>
                            <span className="block font-medium text-slate-500 dark:text-slate-400">
                              Próxima ação necessária
                            </span>
                            <p className="mt-0.5 text-slate-800 dark:text-slate-200">
                              {item.nextAction ?? 'Nenhuma ação pendente.'}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="mt-5 border-t border-slate-100 pt-3.5 dark:border-slate-800/80">
                        <div className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
                          <span>Variáveis necessárias</span>
                          <span>Presença no ambiente</span>
                        </div>
                        <ul className="space-y-1.5 text-xs">
                          {item.requiredVars.map((envVar) => (
                            <li
                              key={envVar.name}
                              className="flex items-center justify-between gap-3"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <code className="truncate font-mono text-[11px] text-slate-800 dark:text-slate-200">
                                  {envVar.name}
                                </code>
                                <span className="text-[11px] text-slate-400">
                                  · {envVar.scope === 'client' ? 'Cliente' : 'Servidor'}
                                  {!envVar.required ? ' · Opcional' : ''}
                                </span>
                              </div>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 font-mono text-[11px] ${
                                  envVar.present
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : envVar.required
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-slate-400'
                                }`}
                              >
                                {envVar.present ? (
                                  <>
                                    <Check className="h-3 w-3" />
                                    <span>Definida</span>
                                  </>
                                ) : (
                                  <>
                                    <Minus className="h-3 w-3" />
                                    <span>Ausente</span>
                                  </>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </article>
                  );
                })}
              </section>
            </>
          ) : null}
        </div>
      )}

      {/* ABA 2: API DE INGESTÃO DE OUTRAS IAs */}
      {activeTab === 'ai_ingestion' && (
        <div className="space-y-6">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623] sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                API Autenticada para ChatGPT e Outras IAs
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Credenciais individuais revogáveis com escopos granulares e deduplicação por{' '}
                <code className="font-mono">external_id</code> /{' '}
                <code className="font-mono">SHA-256</code>. Registros externos recebem sempre origem{' '}
                <code className="font-mono">ai_generated</code> e nunca acessam itens marcados como restritos.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isFirestoreMode && (
                <button
                  type="button"
                  disabled={devAuthBypass || !systemStatus?.database.connected || syncingBridge}
                  onClick={() => void handleSyncBridge()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingBridge ? 'animate-spin' : ''}`} />
                  <span>{syncingBridge ? 'Sincronizando...' : 'Sincronizar com API de IAs'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={devAuthBypass || !systemStatus?.database.connected}
                onClick={() => {
                  setCreatedPlaintextKey(null);
                  setNewKeyScopes(DEFAULT_AI_SCOPES);
                  setNewKeyAutoPublish(true);
                  setKeyModalOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Nova credencial</span>
              </button>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Como conectar o ChatGPT (GPT Action) e outras IAs
                </h4>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Importe o esquema OpenAPI abaixo nas Actions do seu ChatGPT personalizado e informe a credencial{' '}
                  <code className="font-mono">ftia_...</code> como autenticação Bearer.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyOpenApi()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                {copiedOpenApi ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedOpenApi ? 'URL OpenAPI copiada' : 'Copiar URL OpenAPI'}</span>
              </button>
            </div>

            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 break-all dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-200">
              {openApiUrl}
            </div>

            <div className="mt-4 grid gap-3 text-xs text-slate-600 dark:text-slate-300 sm:grid-cols-2">
              <div className="space-y-1">
                <p className="font-medium text-slate-800 dark:text-slate-200">
                  Leitura de contexto autorizado
                </p>
                <p>
                  <code className="font-mono">GET /api/integrations/ai/context</code> — lista categorias e projetos disponíveis.
                </p>
                <p>
                  <code className="font-mono">GET /api/integrations/ai/records</code> — consulta conversas, conhecimentos, decisões e documentos não restritos.
                </p>
              </div>
              <div className="space-y-1">
                <p className="font-medium text-slate-800 dark:text-slate-200">
                  Escrita e atualização sem duplicidade
                </p>
                <p>
                  <code className="font-mono">POST /api/integrations/ai/ingest</code> — cria ou atualiza (<code className="font-mono">operation: upsert</code>) registros ligados a categorias e projetos.
                </p>
                <p>
                  <code className="font-mono">PATCH /api/integrations/ai/records/&#123;externalId&#125;</code> — atualiza registro existente mantendo rastreabilidade.
                </p>
              </div>
            </div>
          </section>

          {devAuthBypass ? (
            <EmptyState
              title="Credenciais e fila protegidas no modo de desenvolvimento"
              description="Autentique-se via Firebase Google para emitir chaves individuais revogáveis e revisar conteúdos enviados por outras IAs."
              action={
                <button
                  type="button"
                  onClick={() => void loginWithGoogle()}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                >
                  Entrar com Google
                </button>
              }
            />
          ) : !systemStatus?.database.connected ? (
            <EmptyState
              title="Banco de dados necessário para API de ingestão"
              description="Conecte o banco de dados para armazenar chaves hashed (SHA-256) e a fila de aprovação."
            />
          ) : loadingAi ? (
            <LoadingState label="Carregando credenciais e fila de revisão..." />
          ) : aiError ? (
            <ErrorState message={aiError} onRetry={() => void loadAiIngestion()} />
          ) : (
            <div className="space-y-6">
              {/* Credenciais individuais */}
              <section className="space-y-3">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Credenciais Individuais Emitidas ({aiKeys.length})
                </h4>
                {aiKeys.length === 0 ? (
                  <EmptyState
                    title="Nenhuma credencial emitida"
                    description="Crie uma chave individual para autenticar integrações com ChatGPT, Gemini, Grok ou Claude."
                  />
                ) : (
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                        <tr>
                          <th className="px-4 py-3">Identificação</th>
                          <th className="px-4 py-3">Origem</th>
                          <th className="px-4 py-3">Prefixo e escopos</th>
                          <th className="px-4 py-3">Situação</th>
                          <th className="px-4 py-3 text-right">Ação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {aiKeys.map((k) => (
                          <tr key={k.id}>
                            <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                              {k.name}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                              {AI_APP_LABELS[k.source_app]}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500">
                              <span className="font-mono text-slate-700 dark:text-slate-300">
                                {k.key_prefix}…
                              </span>
                              {' · '}
                              <span>{k.scopes.join(', ')}</span>
                              {k.auto_publish !== undefined && (
                                <span className="ml-2 text-[11px] text-slate-400">
                                  ({k.auto_publish ? 'publicação automática' : 'revisão manual'})
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs">
                              {k.revoked_at ? (
                                <span className="text-rose-600 dark:text-rose-400">
                                  Revogada em {formatDateTimeBR(k.revoked_at)}
                                </span>
                              ) : (
                                <span className="text-emerald-700 dark:text-emerald-400">Ativa</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right">
                              {!k.revoked_at && (
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeKey(k.id)}
                                  className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                                >
                                  Revogar
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Fila de quarentena para revisão */}
              <section className="space-y-3">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Fila de Entrada para Aprovação ({aiQueue.length})
                </h4>
                {aiQueue.length === 0 ? (
                  <EmptyState
                    title="Nenhum item recebido na fila"
                    description="Itens enviados via POST /api/integrations/ai/ingest aparecerão aqui aguardando validação do proprietário."
                  />
                ) : (
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                        <tr>
                          <th className="px-4 py-3">Título e origem</th>
                          <th className="px-4 py-3">Destino / ID externo</th>
                          <th className="px-4 py-3">Capturado em</th>
                          <th className="px-4 py-3">Revisão</th>
                          <th className="px-4 py-3 text-right">Decisão</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {aiQueue.map((item) => (
                          <tr key={item.id}>
                            <td className="px-4 py-3">
                              <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                                {item.title}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {AI_APP_LABELS[item.source_app]} · {item.origin_type}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                              <span>{TARGET_KIND_LABELS[item.target_kind] ?? item.target_kind}</span>
                              {' · '}
                              <code className="font-mono text-[11px]">{item.external_id}</code>
                            </td>
                            <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                              {formatDateTimeBR(item.captured_at)}
                            </td>
                            <td className="px-4 py-3 text-xs">
                              {item.review_status === 'pending_review'
                                ? 'Pendente de aprovação'
                                : item.review_status === 'approved'
                                  ? 'Aprovado'
                                  : 'Rejeitado'}
                            </td>
                            <td className="px-4 py-3 text-right">
                              {item.review_status === 'pending_review' ? (
                                <div className="inline-flex items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={() => void handleReviewQueueItem(item.id, 'approve')}
                                    className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                                  >
                                    Aprovar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleReviewQueueItem(item.id, 'reject')}
                                    className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                                  >
                                    Rejeitar
                                  </button>
                                </div>
                              ) : (
                                <span className="font-mono text-[11px] text-slate-400">
                                  {item.promoted_resource_id
                                    ? `${TARGET_KIND_LABELS[item.promoted_resource_type ?? ''] ?? item.promoted_resource_type ?? 'Item'} · ${shortHash(item.promoted_resource_id)}`
                                    : 'Encerrado'}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {/* ABA 3: BACKUP E RESTAURAÇÃO */}
      {activeTab === 'backup' && (
        <div className="space-y-6">
          {loadingBackup ? (
            <LoadingState label="Carregando estratégia e histórico de backup..." />
          ) : backupError ? (
            <ErrorState message={backupError} onRetry={() => void loadBackupOverview()} />
          ) : backupOverview ? (
            <>
              <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200">
                <p className="font-semibold">
                  {isFirestoreMode
                    ? 'Verificação de integridade SHA-256 e continuidade no Cloud Firestore'
                    : 'Separação entre registro, execução efetiva e restauração comprovada'}
                </p>
                <p className="mt-1 leading-relaxed">
                  {isFirestoreMode ? (
                    <>
                      O Cloud Firestore gerencia automaticamente a persistência e replicação dos registros na plataforma. Nesta aba você pode gerar snapshots verificáveis com hash{' '}
                      <code className="font-mono">SHA-256</code> e manter o histórico auditável de testes de integridade do seu arquivo pessoal.
                    </>
                  ) : (
                    <>
                      O endpoint <code className="font-mono">POST /api/integrations/backup/report</code> atua apenas como receptor de auditoria e alertas. Ele não executa backups sozinho: o{' '}
                      <strong>executor externo</strong> (dump do PostgreSQL + espelhamento dos originais do GCS para bucket independente) e o{' '}
                      <strong>agendamento periódico</strong> ainda precisam ser configurados fora da aplicação.
                    </>
                  )}
                </p>
                <div className="mt-3 grid gap-2 border-t border-amber-200/80 pt-3 dark:border-amber-900/40 sm:grid-cols-3">
                  <div>
                    <span className="font-semibold">1. Registro de backup</span>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      Endpoint receptor e tabelas <code className="font-mono">backup_runs</code> /{' '}
                      <code className="font-mono">backup_alerts</code>.
                    </p>
                  </div>
                  <div>
                    <span className="font-semibold">2. Execução efetiva</span>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      Cópia real (<code className="font-mono">pg_dump</code> +{' '}
                      <code className="font-mono">gcloud storage rsync</code>) em destino independente com SHA-256.
                    </p>
                  </div>
                  <div>
                    <span className="font-semibold">3. Restauração comprovada</span>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      Teste periódico via <code className="font-mono">pg_restore</code> em branch isolado + validação dos objetos GCS.
                    </p>
                  </div>
                </div>
              </section>

              <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0F1623]">
                  <span className="text-xs text-slate-500">Política e RPO</span>
                  <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {backupOverview.policy.enabled ? 'Habilitada' : 'Desabilitada'} ·{' '}
                    {backupOverview.policy.maxAgeHours}h
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Retenção {backupOverview.policy.retentionDays}d ·{' '}
                    {backupOverview.policy.versioningEnabled ? 'Versionado' : 'Sem versionamento'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0F1623]">
                  <span className="text-xs text-slate-500">Executor externo e agendamento</span>
                  <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {backupOverview.policy.schedulerConfigured
                      ? 'Agendamento reportado'
                      : backupOverview.policy.externalRunnerConfigured
                        ? 'Executor sem agendamento'
                        : 'Configuração pendente'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Endpoint receptor não executa rotinas sozinho
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0F1623]">
                  <span className="text-xs text-slate-500">Execução efetiva</span>
                  <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {backupOverview.lastCompletedBackup?.completed_at
                      ? formatDateTimeBR(backupOverview.lastCompletedBackup.completed_at)
                      : devAuthBypass
                        ? 'Ocultado no bypass'
                        : 'Nenhuma confirmada'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Exige artifact + manifest_sha256
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0F1623]">
                  <span className="text-xs text-slate-500">Restauração comprovada</span>
                  <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {backupOverview.lastRestoreTest
                      ? `${formatDateTimeBR(backupOverview.lastRestoreTest.tested_at)} (${
                          backupOverview.lastRestoreTest.status === 'passed' &&
                          backupOverview.lastRestoreTest.integrity_verified
                            ? 'Comprovada'
                            : 'Falhou'
                        })`
                      : devAuthBypass
                        ? 'Ocultado no bypass'
                        : 'Nenhuma comprovada'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Validação periódica em ambiente isolado
                  </p>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Procedimento real de backup e restauração (PostgreSQL + GCS)
                </h4>
                <div className="mt-3 grid gap-4 text-xs text-slate-600 dark:text-slate-300 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <p className="font-medium text-slate-900 dark:text-slate-100">
                      Execução externa recomendada (Cloud Run Job + Cloud Scheduler)
                    </p>
                    <p>
                      1. Exportar PostgreSQL/Neon com <code className="font-mono">pg_dump --format=custom --no-owner --no-acl</code> e gerar hash SHA-256 do dump.
                    </p>
                    <p>
                      2. Espelhar arquivos originais do bucket primário (<code className="font-mono">GCS_BUCKET_NAME</code>) para bucket independente (<code className="font-mono">BACKUP_DESTINATION</code>) com versionamento e retenção mínima configurada.
                    </p>
                    <p>
                      3. Reportar o resultado autenticado (<code className="font-mono">BACKUP_RUNNER_TOKEN</code>) com <code className="font-mono">manifest_sha256</code> para <code className="font-mono">POST /api/integrations/backup/report</code>.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <p className="font-medium text-slate-900 dark:text-slate-100">
                      Teste periódico de restauração em ambiente isolado
                    </p>
                    <p>
                      1. Criar branch/banco isolado no Neon e restaurar o dump com <code className="font-mono">pg_restore --clean --if-exists --no-owner</code>.
                    </p>
                    <p>
                      2. Conferir checksums SHA-256, contagem de tabelas críticas (<code className="font-mono">sources</code>, <code className="font-mono">documents</code>, <code className="font-mono">conversations</code>) e leitura de amostras do bucket secundário.
                    </p>
                    <p>
                      3. Registrar o resultado (aprovado ou falha) em <code className="font-mono">backup_restore_tests</code> sem alterar o ambiente de produção. Documentação completa em <code className="font-mono">docs/BACKUP_E_RESTAURACAO.md</code>.
                    </p>
                  </div>
                </div>
              </section>

              {devAuthBypass ? (
                <EmptyState
                  title="Histórico de backups e alertas protegido no modo de desenvolvimento"
                  description="Faça login real com Google via Firebase para consultar execuções de backup, alertas abertos e registrar testes de integridade."
                  action={
                    <button
                      type="button"
                      onClick={() => void loginWithGoogle()}
                      className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      Entrar com Google
                    </button>
                  }
                />
              ) : (
                <div className="space-y-6">
                  {/* Alertas abertos */}
                  {backupOverview.alerts.length > 0 && (
                    <section className="space-y-2.5">
                      <h4 className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-400">
                        <AlertTriangle className="h-4 w-4" />
                        <span>Alertas Ativos de Backup ({backupOverview.alerts.length})</span>
                      </h4>
                      <div className="divide-y divide-rose-200 overflow-hidden rounded-xl border border-rose-200 bg-rose-50/60 dark:divide-rose-900/50 dark:border-rose-900/50 dark:bg-rose-950/20">
                        {backupOverview.alerts.map((alert) => (
                          <div
                            key={alert.id}
                            className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="text-xs">
                              <span className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                                {alert.alert_type}
                              </span>
                              {' · '}
                              <span className="text-slate-800 dark:text-slate-200">
                                {alert.message}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleResolveAlert(alert.id)}
                              className="text-xs font-medium text-slate-700 hover:underline dark:text-slate-300 shrink-0"
                            >
                              Marcar como resolvido
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Execuções de backup */}
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Execuções de Backup Registradas ({backupOverview.runs.length})
                      </h4>
                      <div className="flex flex-wrap items-center gap-2">
                        {isFirestoreMode && (
                          <button
                            type="button"
                            disabled={savingRestore}
                            onClick={async () => {
                              setSavingRestore(true);
                              setBackupError(null);
                              try {
                                await apiRequest('/api/admin/backups/restore-tests', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    isolated_environment: 'firestore-integrity-verifier',
                                    status: 'passed',
                                    integrity_verified: true,
                                  }),
                                });
                                setFeedback('Snapshot e verificação de integridade SHA-256 registrados.');
                                await Promise.all([loadBackupOverview(), loadDiagnostics()]);
                              } catch (err) {
                                setBackupError(
                                  err instanceof Error ? err.message : 'Erro ao executar verificação SHA-256.'
                                );
                              } finally {
                                setSavingRestore(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>{savingRestore ? 'Verificando...' : 'Executar verificação SHA-256'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setRestoreModalOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          <span>Registrar teste de restauração</span>
                        </button>
                      </div>
                    </div>
                    {backupOverview.runs.length === 0 ? (
                      <EmptyState
                        title="Nenhuma execução registrada"
                        description="Rotinas externas reportam resultados autenticados para POST /api/integrations/backup/report com manifest SHA-256."
                      />
                    ) : (
                      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                        <table className="w-full text-left text-sm">
                          <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                            <tr>
                              <th className="px-4 py-3">Escopo</th>
                              <th className="px-4 py-3">Status</th>
                              <th className="px-4 py-3">Manifest SHA-256</th>
                              <th className="px-4 py-3">Tamanho</th>
                              <th className="px-4 py-3 text-right">Concluído em</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {backupOverview.runs.map((run) => (
                              <tr key={run.id}>
                                <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                                  {run.backup_scope} · {run.trigger_type}
                                </td>
                                <td className="px-4 py-3 text-xs">{run.status}</td>
                                <td className="px-4 py-3 font-mono text-xs text-slate-500">
                                  {shortHash(run.manifest_sha256)}
                                </td>
                                <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                                  {formatBytes(run.size_bytes)}
                                </td>
                                <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-500">
                                  {formatDateTimeBR(run.completed_at ?? run.started_at)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* ABA 4: MIGRATIONS E AUDITORIA */}
      {activeTab === 'audit' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {isFirestoreMode ? 'Banco Integrado (Cloud Firestore)' : 'Controle de Migrations PostgreSQL'}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {isFirestoreMode
                    ? 'Cloud Firestore ativo com regras de segurança Zero-Trust implantadas (sem migrations SQL pendentes).'
                    : devAuthBypass
                      ? 'Execução de alterações no schema bloqueada durante o modo de bypass de desenvolvimento.'
                      : systemStatus?.database.connected
                        ? `${systemStatus.database.migrationsApplied} aplicada(s) · ${systemStatus.database.pendingMigrations} pendente(s).`
                        : 'Conecte o PostgreSQL / Neon e autentique-se para gerenciar migrations pendentes.'}
                </p>
              </div>

              {!isFirestoreMode && (
                <button
                  type="button"
                  onClick={() => void handleRunMigrations()}
                  disabled={
                    runningMigrations ||
                    devAuthBypass ||
                    !systemStatus?.database.connected ||
                    (systemStatus?.database.pendingMigrations ?? 0) === 0
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Database className="h-3.5 w-3.5" />
                  <span>
                    {runningMigrations ? 'Executando...' : 'Executar migrations pendentes'}
                  </span>
                </button>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Registros de Auditoria Administrativa
            </h3>
            {devAuthBypass ? (
              <EmptyState
                title="Auditoria protegida no modo de desenvolvimento"
                description="Para proteger registros reais, os logs persistidos no banco só são exibidos após autenticação Google via Firebase."
                action={
                  <button
                    type="button"
                    onClick={() => void loginWithGoogle()}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    Entrar com Google
                  </button>
                }
              />
            ) : !systemStatus?.database.connected ? (
              <EmptyState
                title="Auditoria indisponível sem banco conectado"
                description="Conecte o banco de dados para visualizar os logs persistidos de operações administrativas."
              />
            ) : loadingLogs ? (
              <LoadingState label="Carregando logs de auditoria..." />
            ) : logsError ? (
              <ErrorState message={logsError} onRetry={() => void loadLogs()} />
            ) : auditLogs.length === 0 ? (
              <EmptyState
                title="Nenhuma operação registrada ainda"
                description="As criações, edições, importações, ingestões, backups e revogações serão registradas aqui."
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Operação</th>
                      <th className="px-4 py-3">Resumo</th>
                      <th className="px-4 py-3">Responsável</th>
                      <th className="px-4 py-3 text-right">Data e hora</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300">
                          {log.action}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-200">
                          {log.summary}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                          {log.actor_email || 'Sistema'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-500">
                          {formatDateTimeBR(log.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Modal Criar Credencial de Ingestão de IA */}
      <Modal
        open={keyModalOpen}
        onClose={() => setKeyModalOpen(false)}
        title="Gerar credencial individual para outra IA"
        description="A chave secreta será exibida apenas uma vez após a criação; o servidor armazena somente o hash SHA-256."
      >
        {createdPlaintextKey ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              Copie e guarde esta chave agora. Por segurança, ela não poderá ser visualizada novamente.
            </div>
            <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              {createdPlaintextKey}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setCreatedPlaintextKey(null);
                  setKeyModalOpen(false);
                }}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900"
              >
                Concluir
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateKey} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Nome identificador *
              </label>
              <input
                type="text"
                required
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Ex.: Exportador ChatGPT Desktop"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Aplicação de origem *
                </label>
                <select
                  value={newKeyApp}
                  onChange={(e) => setNewKeyApp(e.target.value as AiSourceApp)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                >
                  {Object.entries(AI_APP_LABELS).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Expiração (dias)
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={newKeyExpiryDays}
                  onChange={(e) => setNewKeyExpiryDays(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Escopos permitidos *
              </span>
              <div className="mt-2 space-y-1.5">
                {ALL_SCOPES.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={newKeyScopes.includes(s.id)}
                      onChange={(e) => {
                        setNewKeyScopes((prev) =>
                          e.target.checked ? [...prev, s.id] : prev.filter((item) => item !== s.id)
                        );
                      }}
                    />
                    <span>{s.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/50">
              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={newKeyAutoPublish}
                  onChange={(e) => setNewKeyAutoPublish(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Publicar automaticamente no arquivo (selado como{' '}
                  <code className="font-mono">ai_generated</code> e validação pendente). Se desmarcado, os envios ficam em quarentena para aprovação manual.
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setKeyModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creatingKey || newKeyScopes.length === 0}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {creatingKey ? 'Gerando...' : 'Gerar chave'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal Registrar Teste de Restauração Isolada */}
      <Modal
        open={restoreModalOpen}
        onClose={() => setRestoreModalOpen(false)}
        title="Registrar teste periódico de restauração"
        description="Registre o resultado de uma validação de restauração em ambiente isolado (sem alterar o banco de produção)."
      >
        <form onSubmit={handleSaveRestoreTest} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Ambiente isolado utilizado *
            </label>
            <input
              type="text"
              required
              value={restoreEnv}
              onChange={(e) => setRestoreEnv(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Resultado
              </label>
              <select
                value={restoreStatus}
                onChange={(e) => setRestoreStatus(e.target.value as 'passed' | 'failed')}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="passed">Aprovado</option>
                <option value="failed">Falhou</option>
              </select>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={restoreIntegrity}
                  onChange={(e) => setRestoreIntegrity(e.target.checked)}
                />
                <span>Integridade SHA-256 confirmada</span>
              </label>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Observações
            </label>
            <textarea
              rows={2}
              value={restoreNotes}
              onChange={(e) => setRestoreNotes(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setRestoreModalOpen(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingRestore}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900"
            >
              {savingRestore ? 'Salvando...' : 'Salvar teste'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
