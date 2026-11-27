import { useCallback, useEffect, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import type { NavSectionId } from '../layouts/AppShell';
import { apiRequest } from '../services/apiClient';
import type { SearchResultItem } from '../types/archive';
import {
  formatDateBR,
  ORIGIN_LABELS,
  PRIVACY_LABELS,
  RECORD_TYPE_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

interface ArchiveBrowserPageProps {
  onNavigate: (section: NavSectionId) => void;
}

export function ArchiveBrowserPage({ onNavigate }: ArchiveBrowserPageProps) {
  const [items, setItems] = useState<SearchResultItem[]>([]);
  const [filterType, setFilterType] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadArchive = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = filterType !== 'all' ? `?recordType=${encodeURIComponent(filterType)}` : '';
      const res = await apiRequest<{ items: SearchResultItem[] }>(`/api/search${qs}`);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar registros do arquivo.');
    } finally {
      setLoading(false);
    }
  }, [filterType]);

  useEffect(() => {
    void loadArchive();
  }, [loadArchive]);

  const tabs = [
    { id: 'all', label: 'Todos' },
    { id: 'conversation', label: 'Conversas' },
    { id: 'document', label: 'Documentos' },
    { id: 'knowledge_note', label: 'Conhecimentos' },
    { id: 'decision', label: 'Decisões' },
    { id: 'project', label: 'Projetos' },
  ];

  const sectionForType = (type: string): NavSectionId => {
    if (type === 'conversation') return 'conversations';
    if (type === 'document') return 'documents';
    if (type === 'knowledge_note') return 'knowledge';
    if (type === 'decision') return 'decisions';
    if (type === 'project') return 'projects';
    return 'archive';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Acervo unificado
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Todos os registros preservados no PostgreSQL com origem, validação e privacidade.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterType(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filterType === tab.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadArchive()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum registro encontrado neste filtro"
          description="Cadastre conversas, documentos, projetos ou notas de conhecimento para visualizá-los no índice geral do arquivo."
          action={
            <button
              type="button"
              onClick={() => onNavigate('documents')}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Importar ou cadastrar registro
            </button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Título e síntese</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Origem</th>
                  <th className="px-4 py-3">Validação</th>
                  <th className="px-4 py-3">Privacidade</th>
                  <th className="px-4 py-3 text-right">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {items.map((item) => (
                  <tr
                    key={`${item.record_type}-${item.id}`}
                    onClick={() => onNavigate(sectionForType(item.record_type))}
                    className="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <td className="px-4 py-3.5">
                      <p className="font-medium text-slate-900 dark:text-slate-100">{item.title}</p>
                      {item.excerpt && (
                        <p className="mt-0.5 line-clamp-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                          {item.excerpt}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {RECORD_TYPE_LABELS[item.record_type]}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {ORIGIN_LABELS[item.origin_type]}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {VALIDATION_LABELS[item.validation_status]}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {PRIVACY_LABELS[item.privacy_level]}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateBR(item.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
