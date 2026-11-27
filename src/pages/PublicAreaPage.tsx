import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, Calendar, Lock } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { apiRequest } from '../services/apiClient';
import { formatDateBR, RECORD_TYPE_LABELS } from '../utilities/formatters';

interface PublicShareItem {
  id: string;
  share_token?: string;
  target_type: string;
  public_title: string;
  public_summary: string;
  expires_at: string | null;
  created_at: string;
}

interface PublicAreaPageProps {
  shareToken: string | null;
  onSelectShareToken: (token: string | null) => void;
}

export function PublicAreaPage({ shareToken, onSelectShareToken }: PublicAreaPageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [databaseReady, setDatabaseReady] = useState(true);
  const [items, setItems] = useState<PublicShareItem[]>([]);
  const [selectedItem, setSelectedItem] = useState<PublicShareItem | null>(null);

  const loadPublicContent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (shareToken) {
        const res = await apiRequest<{ item: PublicShareItem }>(
          `/api/public/share/${encodeURIComponent(shareToken)}`,
          { requireAuth: false }
        );
        setSelectedItem(res.item);
        setDatabaseReady(true);
      } else {
        setSelectedItem(null);
        const res = await apiRequest<{ databaseReady: boolean; items: PublicShareItem[] }>(
          '/api/public/archive',
          { requireAuth: false }
        );
        setDatabaseReady(res.databaseReady);
        setItems(res.items);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar o conteúdo autorizado.'
      );
    } finally {
      setLoading(false);
    }
  }, [shareToken]);

  useEffect(() => {
    void loadPublicContent();
  }, [loadPublicContent]);

  if (loading) {
    return <LoadingState label="Consultando conteúdos autorizados..." />;
  }

  if (error) {
    return (
      <div className="space-y-4">
        {shareToken && (
          <button
            type="button"
            onClick={() => onSelectShareToken(null)}
            className="inline-flex items-center gap-2 text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Voltar à listagem pública</span>
          </button>
        )}
        <ErrorState message={error} onRetry={() => void loadPublicContent()} />
      </div>
    );
  }

  if (shareToken && selectedItem) {
    return (
      <article className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-[#0F1623]">
        <button
          type="button"
          onClick={() => onSelectShareToken(null)}
          className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Voltar para a área pública</span>
        </button>

        <header className="space-y-2 border-b border-slate-200 pb-5 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{RECORD_TYPE_LABELS[selectedItem.target_type] ?? 'Registro selecionado'}</span>
            <span aria-hidden="true">·</span>
            <span>Publicado em {formatDateBR(selectedItem.created_at)}</span>
            {selectedItem.expires_at && (
              <>
                <span aria-hidden="true">·</span>
                <span>Válido até {formatDateBR(selectedItem.expires_at)}</span>
              </>
            )}
          </div>
          <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-slate-100">
            {selectedItem.public_title}
          </h1>
        </header>

        <div className="prose prose-slate max-w-none whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:prose-invert dark:text-slate-300">
          {selectedItem.public_summary}
        </div>
      </article>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
          <Lock className="h-3.5 w-3.5" />
          <span>Consulta pública controlada</span>
          <span aria-hidden="true">·</span>
          <span>Somente leitura</span>
        </div>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Conteúdos selecionados para consulta pública
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          Esta área exibe exclusivamente resumos e registros aprovados explicitamente pelo proprietário. Documentos originais, conversas privadas e registros internos não são expostos.
        </p>
      </div>

      {!databaseReady ? (
        <EmptyState
          title="Área pública aguardando configuração do banco de dados"
          description="Quando o PostgreSQL (Neon) estiver conectado e houver registros explicitamente autorizados pelo proprietário, eles aparecerão nesta página."
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum conteúdo publicado no momento"
          description="Todos os registros do arquivo são privados por padrão. Somente itens compartilhados explicitamente como listagem pública são exibidos aqui."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => item.share_token && onSelectShareToken(item.share_token)}
              className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-[#0F1623] dark:hover:border-blue-700"
            >
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>{RECORD_TYPE_LABELS[item.target_type] ?? 'Resumo público'}</span>
                  <span aria-hidden="true">·</span>
                  <Calendar className="h-3.5 w-3.5" />
                  <span className="tabular-nums">{formatDateBR(item.created_at)}</span>
                </div>
                <h2 className="mt-2.5 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  {item.public_title}
                </h2>
                <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {item.public_summary}
                </p>
              </div>
              <span className="mt-4 text-xs font-medium text-blue-600 dark:text-blue-400">
                Ler registro autorizado →
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
