import { useCallback, useEffect, useState } from 'react';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { apiRequest } from '../services/apiClient';
import type { SearchResultItem } from '../types/archive';
import {
  formatDateTimeBR,
  ORIGIN_LABELS,
  RECORD_TYPE_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

export function TimelinePage() {
  const [items, setItems] = useState<SearchResultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: SearchResultItem[] }>('/api/timeline');
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar linha do tempo.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          Linha do tempo do arquivo
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Evolução cronológica de conversas, documentos, projetos, conhecimentos e decisões.
        </p>
      </div>

      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadTimeline()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum evento na linha do tempo"
          description="À medida que conversas, documentos, projetos e decisões forem registrados, eles aparecerão aqui em ordem cronológica."
        />
      ) : (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623]">
          {items.map((item) => (
            <div key={`${item.record_type}-${item.id}`} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {RECORD_TYPE_LABELS[item.record_type]}
                  </span>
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
                <h3 className="mt-1 font-medium text-slate-900 dark:text-slate-100">
                  {item.title}
                </h3>
                {item.excerpt && (
                  <p className="mt-1 line-clamp-2 text-sm text-slate-600 dark:text-slate-300">
                    {item.excerpt}
                  </p>
                )}
              </div>
              <time className="shrink-0 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                {formatDateTimeBR(item.created_at)}
              </time>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
