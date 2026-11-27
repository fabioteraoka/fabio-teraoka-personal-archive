import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  HardDrive,
  Minus,
  MinusCircle,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { apiRequest } from '../services/apiClient';
import type {
  AuditLog,
  DiagnosticStatus,
  DiagnosticsReport,
  IntegrationDiagnostic,
} from '../types/archive';
import { formatDateTimeBR } from '../utilities/formatters';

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
    label: 'Erro',
    textClass: 'text-rose-700 dark:text-rose-400',
    icon: XCircle,
  },
  not_configured: {
    label: 'Não configurado',
    textClass: 'text-slate-500 dark:text-slate-400',
    icon: MinusCircle,
  },
};

const SERVICE_ICONS: Record<IntegrationDiagnostic['id'], typeof Database> = {
  postgresql: Database,
  firebase_auth: ShieldCheck,
  gcs_storage: HardDrive,
  ai_api: Cpu,
  backup: Archive,
};

export function AdminPage() {
  const { systemStatus, devAuthBypass, refreshStatus } = useAuth();
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(true);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testingTarget, setTestingTarget] = useState<IntegrationDiagnostic['id'] | null>(null);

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
    void loadLogs();
  }, [loadLogs]);

  const handleRefreshAll = async () => {
    await Promise.all([refreshStatus(), loadDiagnostics(), loadLogs()]);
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
    <div className="space-y-8">
      {/* Cabeçalho Executivo */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Administração e Diagnóstico de Integrações
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Visão independente da disponibilidade real de serviços externos, migrations e trilha de auditoria.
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
            title={
              anyLiveTestable
                ? 'Executar testes reais de conexão nos serviços configurados'
                : 'Configure ao menos uma integração testável para executar testes reais'
            }
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap"
          >
            <Play className={`h-3.5 w-3.5 ${testingAll ? 'animate-spin' : ''}`} />
            <span>{testingAll ? 'Testando conexões...' : 'Testar todas as conexões'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {diagnosticsError && (
        <ErrorState message={diagnosticsError} onRetry={() => void loadDiagnostics()} />
      )}

      {/* Resumo Executivo */}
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
                  ? 'Inclui testes reais de conectividade'
                  : 'Leitura de configuração (sem marcar serviços como conectados sem teste)'}
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                Segredos e valores de variáveis nunca são exibidos
              </span>
            </div>
          </section>

          {/* Painel das 5 Integrações Externas */}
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
                    {/* Cabeçalho do Serviço */}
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
                              Testado em {formatDateTimeBR(item.testedAt)}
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

                    {/* Resumo objetivo */}
                    <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                      {item.summary}
                    </p>

                    {/* Indicadores do Serviço */}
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

                    {/* Impedimento & Próxima ação */}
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

                  {/* Variáveis Necessárias (apenas nomes e presença booleana) */}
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

      {/* Execução de Migrations do PostgreSQL */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Controle de Migrations PostgreSQL
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {devAuthBypass
                ? 'Execução de alterações no schema bloqueada durante o modo de bypass de desenvolvimento.'
                : systemStatus?.database.connected
                  ? `${systemStatus.database.migrationsApplied} aplicada(s) · ${systemStatus.database.pendingMigrations} pendente(s).`
                  : 'Conecte o PostgreSQL / Neon e autentique-se para gerenciar migrations pendentes.'}
            </p>
          </div>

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
        </div>
      </section>

      {/* Logs de Auditoria */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Registros de Auditoria Administrativa
        </h3>
        {devAuthBypass ? (
          <EmptyState
            title="Auditoria protegida no modo de desenvolvimento"
            description="Para proteger registros reais, os logs persistidos no banco só são exibidos após autenticação Google via Firebase."
          />
        ) : !systemStatus?.database.connected ? (
          <EmptyState
            title="Auditoria indisponível sem PostgreSQL"
            description="Conecte o banco Neon PostgreSQL para visualizar os logs persistidos de operações administrativas."
          />
        ) : loadingLogs ? (
          <LoadingState label="Carregando logs de auditoria..." />
        ) : logsError ? (
          <ErrorState message={logsError} onRetry={() => void loadLogs()} />
        ) : auditLogs.length === 0 ? (
          <EmptyState
            title="Nenhuma operação registrada ainda"
            description="As criações, edições, importações, compartilhamentos e revogações serão registradas automaticamente aqui."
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
  );
}
