import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { apiRequest } from '../services/apiClient';
import type { Category, Project, SearchResultItem } from '../types/archive';
import {
  formatDateBR,
  ORIGIN_LABELS,
  RECORD_TYPE_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

interface SearchPageProps {
  initialQuery?: string;
}

export function SearchPage({ initialQuery = '' }: SearchPageProps) {
  const [q, setQ] = useState(initialQuery);
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [originType, setOriginType] = useState('');
  const [recordType, setRecordType] = useState('');
  const [aiProvider, setAiProvider] = useState('');
  const [validationStatus, setValidationStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQ(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    void (async () => {
      try {
        const [cRes, pRes] = await Promise.all([
          apiRequest<{ items: Category[] }>('/api/categories'),
          apiRequest<{ items: Project[] }>('/api/projects'),
        ]);
        setCategories(cRes.items);
        setProjects(pRes.items);
      } catch {
        // Erros tratados na pesquisa principal
      }
    })();
  }, []);

  const executeSearch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (categoryId) params.set('categoryId', categoryId);
      if (projectId) params.set('projectId', projectId);
      if (originType) params.set('originType', originType);
      if (recordType) params.set('recordType', recordType);
      if (aiProvider) params.set('aiProvider', aiProvider);
      if (validationStatus) params.set('validationStatus', validationStatus);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);

      const res = await apiRequest<{ items: SearchResultItem[] }>(
        `/api/search?${params.toString()}`
      );
      setResults(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao executar pesquisa textual.');
    } finally {
      setLoading(false);
    }
  }, [q, categoryId, projectId, originType, recordType, aiProvider, validationStatus, dateFrom, dateTo]);

  useEffect(() => {
    void executeSearch();
  }, [executeSearch]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeSearch();
  };

  const clearFilters = () => {
    setQ('');
    setCategoryId('');
    setProjectId('');
    setOriginType('');
    setRecordType('');
    setAiProvider('');
    setValidationStatus('');
    setDateFrom('');
    setDateTo('');
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          Pesquisa Textual no Arquivo
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Busca parametrizada em português por palavras-chave, plataforma de IA, contexto e filtros de rastreabilidade.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]"
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar por palavras-chave em títulos, conteúdos, resumos e decisões..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
          >
            Buscar
          </button>
          <button
            type="button"
            onClick={clearFilters}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            Limpar
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <select
            aria-label="Filtrar por categoria"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todas as categorias</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code ? `${c.code} — ${c.name}` : c.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por origem"
            value={originType}
            onChange={(e) => setOriginType(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todas as origens</option>
            <option value="owner_confirmed">Confirmado pelo proprietário</option>
            <option value="extracted_from_document">Extraído de documento</option>
            <option value="reported_in_conversation">Relatado em conversa</option>
            <option value="ai_generated">Produzido por IA</option>
            <option value="pending_validation">Pendente de validação</option>
          </select>

          <select
            aria-label="Filtrar por tipo de registro"
            value={recordType}
            onChange={(e) => setRecordType(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todos os tipos</option>
            <option value="conversation">Conversa de IA</option>
            <option value="notebook">Caderno NotebookLM</option>
            <option value="document">Documento</option>
            <option value="project">Projeto</option>
            <option value="knowledge_note">Conhecimento</option>
            <option value="decision">Decisão</option>
          </select>

          <select
            aria-label="Filtrar por plataforma de IA"
            value={aiProvider}
            onChange={(e) => setAiProvider(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todas as plataformas</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="grok">Grok</option>
            <option value="gemini">Gemini</option>
            <option value="notebooklm">NotebookLM</option>
            <option value="claude">Claude</option>
            <option value="custom">Personalizado</option>
          </select>

          <select
            aria-label="Filtrar por projeto"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todos os projetos</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por validação"
            value={validationStatus}
            onChange={(e) => setValidationStatus(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Todas as validações</option>
            <option value="validated">Validado</option>
            <option value="pending">Pendente de validação</option>
            <option value="needs_review">Em revisão</option>
            <option value="rejected">Descartado</option>
          </select>

          <div className="flex items-center gap-1.5 sm:col-span-2">
            <input
              type="date"
              aria-label="Data inicial"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              type="date"
              aria-label="Data final"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
        </div>
      </form>

      {loading ? (
        <LoadingState label="Pesquisando no arquivo privado..." />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void executeSearch()} />
      ) : results.length === 0 ? (
        <EmptyState
          title="Nenhum resultado encontrado"
          description="Nenhum registro corresponde aos termos ou filtros informados."
        />
      ) : (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623]">
          {results.map((item) => (
            <div key={`${item.record_type}-${item.id}`} className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {RECORD_TYPE_LABELS[item.record_type] ?? item.record_type}
                  </span>
                  {item.ai_provider && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="uppercase">{item.ai_provider}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{ORIGIN_LABELS[item.origin_type]}</span>
                  <span aria-hidden="true">·</span>
                  <span>{VALIDATION_LABELS[item.validation_status]}</span>
                  {item.category_name && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{item.category_name}</span>
                    </>
                  )}
                </div>
                <span className="font-mono tabular-nums">{formatDateBR(item.created_at)}</span>
              </div>
              <h3 className="mt-1.5 font-medium text-slate-900 dark:text-slate-100">
                {item.title}
              </h3>
              {item.excerpt && (
                <p className="mt-1 line-clamp-2 text-sm text-slate-600 dark:text-slate-300">
                  {item.excerpt}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
