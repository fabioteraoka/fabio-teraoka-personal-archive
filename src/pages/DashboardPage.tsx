import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  FilePlus2,
  FolderPlus,
  KeyRound,
  MessageSquarePlus,
  Search,
  Upload,
} from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { IntegrationNotice } from '../components/IntegrationNotice';
import type { NavSectionId } from '../layouts/AppShell';
import { apiRequest } from '../services/apiClient';
import type { DashboardSummary } from '../types/archive';
import {
  formatDateBR,
  formatDateTimeBR,
  getGreetingPT,
  ORIGIN_LABELS,
  PROJECT_STATUS_LABELS,
  RECORD_TYPE_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

interface DashboardPageProps {
  onNavigate: (section: NavSectionId, initialQuery?: string) => void;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const { authUser, devAuthBypass, systemStatus } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const loadDashboard = useCallback(async () => {
    if (!systemStatus?.database.connected && !devAuthBypass) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<DashboardSummary>('/api/dashboard');
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o painel inicial.');
    } finally {
      setLoading(false);
    }
  }, [systemStatus?.database.connected, devAuthBypass]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleGlobalSearch = (e: FormEvent) => {
    e.preventDefault();
    onNavigate('search', searchQuery.trim());
  };

  const firstName = authUser?.displayName?.split(' ')[0];
  const totalUserRecords =
    (summary?.counts.conversations ?? 0) +
    (summary?.counts.documents ?? 0) +
    (summary?.counts.projects ?? 0) +
    (summary?.counts.knowledgeNotes ?? 0) +
    (summary?.counts.decisions ?? 0);

  return (
    <div className="space-y-6">
      <IntegrationNotice
        status={systemStatus}
        onNavigateAdmin={() => onNavigate('admin')}
      />

      {/* Saudação e Pesquisa Global */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {firstName ? `${getGreetingPT()}, ${firstName}` : `${getGreetingPT()} — Visão geral do arquivo`}
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {devAuthBypass
                ? 'Modo de navegação em desenvolvimento ativo: registros reais permanecem protegidos até o login Google ser validado.'
                : 'Visão consolidada do seu arquivo pessoal privado, com rastreabilidade de origem e validação.'}
            </p>
          </div>

          <form onSubmit={handleGlobalSearch} className="flex w-full max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Pesquisar conversas, documentos, projetos..."
                aria-label="Pesquisa global no arquivo"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-blue-500"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              Pesquisar
            </button>
          </form>
        </div>

        {/* Atalhos rápidos */}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Importar conversas</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>Adicionar documento</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('conversations')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>Registrar conversa</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>Criar projeto</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('knowledge')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Registrar conhecimento</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('ai_integrations')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Integrações com IAs</span>
          </button>
        </div>
      </section>

      {!systemStatus?.database.connected && !devAuthBypass ? (
        <EmptyState
          title={
            systemStatus?.database.configured
              ? 'Falha de conexão com o PostgreSQL configurado'
              : 'PostgreSQL ainda não provisionado neste ambiente'
          }
          description={
            systemStatus?.database.configured
              ? 'As credenciais do banco estão presentes, mas a conexão falhou. Verifique a conectividade e o estado do serviço na seção Administração.'
              : 'Nenhuma instância Neon (DATABASE_URL) ou Cloud SQL (SQL_*) foi vinculada ao servidor ainda. Provisione ou vincule o banco e aplique as migrations em Administração.'
          }
          action={
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Verificar diagnóstico em Administração
            </button>
          }
        />
      ) : loading ? (
        <LoadingState label="Carregando métricas do arquivo..." />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadDashboard()} />
      ) : summary ? (
        <>
          {/* 4 Métricas Principais */}
          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Conversas importadas
              </p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.counts.conversations}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Documentos cadastrados
              </p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.counts.documents}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Projetos
              </p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.counts.projects}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Categorias ativas
              </p>
              <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.counts.categories}
              </p>
            </div>
          </section>

          {totalUserRecords === 0 ? (
            <EmptyState
              title="Seu arquivo pessoal está pronto para o primeiro registro"
              description="As 12 categorias iniciais já estão estruturadas. Importe seu primeiro arquivo (ChatGPT ZIP, Google Takeout, Grok, PDF, Markdown) ou crie seu primeiro projeto e conversa."
              action={
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('documents')}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    Importar primeiro arquivo
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('categories')}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Revisar categorias
                  </button>
                </div>
              }
            />
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Últimos registros adicionados */}
              <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Últimos registros adicionados
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('archive')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>Ver tudo</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {summary.recentRecords.map((item) => (
                    <div key={`${item.record_type}-${item.id}`} className="py-3">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {item.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{RECORD_TYPE_LABELS[item.record_type]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ORIGIN_LABELS[item.origin_type]}</span>
                        {item.category_name && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.category_name}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatDateBR(item.created_at)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Projetos em andamento */}
              <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Projetos em andamento
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('projects')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>Gerenciar</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                {summary.activeProjects.length === 0 ? (
                  <p className="py-6 text-sm text-slate-500 dark:text-slate-400">
                    Nenhum projeto com status "Em andamento" no momento.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {summary.activeProjects.map((project) => (
                      <div key={project.id} className="py-3">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {project.title}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>{PROJECT_STATUS_LABELS[project.status]}</span>
                          {project.category_name && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{project.category_name}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">Atualizado em {formatDateBR(project.updated_at)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Registros pendentes de validação */}
              <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Pendentes de validação ({summary.counts.pendingValidation})
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('knowledge')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>Revisar</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                {summary.pendingItems.length === 0 ? (
                  <p className="py-6 text-sm text-slate-500 dark:text-slate-400">
                    Nenhum item aguardando revisão ou confirmação.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {summary.pendingItems.map((item) => (
                      <div key={`${item.record_type}-${item.id}`} className="py-3">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {item.title}
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>{RECORD_TYPE_LABELS[item.record_type] ?? item.record_type}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ORIGIN_LABELS[item.origin_type]}</span>
                          <span aria-hidden="true">·</span>
                          <span>{VALIDATION_LABELS.pending}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Atividades recentes */}
              <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Atividades recentes
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('admin')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>Auditoria</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
                {summary.recentActivity.length === 0 ? (
                  <p className="py-6 text-sm text-slate-500 dark:text-slate-400">
                    Nenhuma operação registrada ainda.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {summary.recentActivity.map((log) => (
                      <div key={log.id} className="py-3">
                        <p className="text-sm text-slate-800 dark:text-slate-200">{log.summary}</p>
                        <p className="mt-1 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                          {formatDateTimeBR(log.created_at)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
