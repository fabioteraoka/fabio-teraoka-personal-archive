import { useCallback, useEffect, useState } from 'react';
import { Database, HardDrive, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { apiRequest } from '../services/apiClient';
import type { AuditLog } from '../types/archive';
import { formatDateTimeBR } from '../utilities/formatters';

export function AdminPage() {
  const { systemStatus, refreshStatus } = useAuth();
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [runningMigrations, setRunningMigrations] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    if (!systemStatus?.database.connected) return;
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
  }, [systemStatus?.database.connected]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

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
      await refreshStatus();
      await loadLogs();
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Erro ao executar migrations.');
    } finally {
      setRunningMigrations(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Administração e Configurações
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Diagnóstico real das integrações externas, migrations do PostgreSQL e trilha de auditoria administrativa.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Atualizar status</span>
        </button>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {/* Cards de Status Real */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Database className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>PostgreSQL (Neon)</span>
          </div>
          <dl className="mt-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">DATABASE_URL</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.database.configured ? 'Definida no servidor' : 'Não configurada'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Conexão</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.database.connected ? 'Conectado' : 'Desconectado'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Migrations aplicadas</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {systemStatus?.database.migrationsApplied ?? 0}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Migrations pendentes</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {systemStatus?.database.pendingMigrations ?? 0}
              </dd>
            </div>
          </dl>
          {systemStatus?.database.connected && (
            <button
              type="button"
              onClick={() => void handleRunMigrations()}
              disabled={runningMigrations}
              className="mt-4 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {runningMigrations ? 'Executando...' : 'Executar migrations pendentes'}
            </button>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>Autenticação e Segurança</span>
          </div>
          <dl className="mt-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Firebase Web SDK</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.auth.firebaseClientConfigured ? 'Configurado' : 'Pendente'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Verificação Server-Side</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.auth.firebaseServerConfigured ? 'Ativa' : 'Pendente'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Administrador no servidor</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.auth.adminConfigured ? 'Restrito por UID/E-mail' : 'Pendente'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Provedor permitido</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">Google (OAuth)</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">DEV_AUTH_BYPASS</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.auth.devAuthBypass ? 'Ativo (somente dev)' : 'Desativado'}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <HardDrive className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>StorageService (Arquivos)</span>
          </div>
          <dl className="mt-4 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">Driver configurado</dt>
              <dd className="font-mono uppercase text-slate-800 dark:text-slate-200">
                {systemStatus?.storage.driver ?? 'gcs'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Bucket GCS</dt>
              <dd className="font-medium text-slate-800 dark:text-slate-200">
                {systemStatus?.storage.configured ? 'Conectado' : 'Aguardando GCS_BUCKET_NAME'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Limite de upload</dt>
              <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {systemStatus?.storage.maxUploadSizeMb ?? 50} MB
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Integridade</dt>
              <dd className="font-mono text-slate-800 dark:text-slate-200">SHA-256</dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Logs de Auditoria */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Registros de Auditoria Administrativa
        </h3>
        {!systemStatus?.database.connected ? (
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
