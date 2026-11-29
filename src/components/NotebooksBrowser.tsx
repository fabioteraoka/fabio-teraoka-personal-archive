import { useCallback, useEffect, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Download, FileText, Search, Sparkles } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from './EmptyState';
import { Modal } from './Modal';
import { apiRequest, downloadPrivateBackupObject } from '../services/apiClient';
import type { NotebookRecord } from '../types/archive';
import {
  formatBytes,
  formatDateTimeBR,
  ORIGIN_LABELS,
  shortHash,
  VALIDATION_LABELS,
} from '../utilities/formatters';

interface PaginatedNotebooksResponse {
  items: NotebookRecord[];
  total: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
}

export function NotebooksBrowser() {
  const [notebooks, setNotebooks] = useState<NotebookRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detailNotebook, setDetailNotebook] = useState<NotebookRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const pageSize = 12;

  const loadNotebooks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (searchTerm.trim()) {
        params.set('q', searchTerm.trim());
      }
      const res = await apiRequest<PaginatedNotebooksResponse>(
        `/api/notebooks?${params.toString()}`
      );
      setNotebooks(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages ?? Math.max(1, Math.ceil(res.total / pageSize)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar cadernos do NotebookLM.');
    } finally {
      setLoading(false);
    }
  }, [page, searchTerm]);

  useEffect(() => {
    void loadNotebooks();
  }, [loadNotebooks]);

  const openNotebookDetail = async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await apiRequest<{ item: NotebookRecord }>(`/api/notebooks/${id}`);
      setDetailNotebook(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar detalhes do caderno.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDownload = async (objectKey: string, filename: string) => {
    setDownloadingKey(objectKey);
    try {
      await downloadPrivateBackupObject(objectKey, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao baixar arquivo do caderno.');
    } finally {
      setDownloadingKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setPage(1);
            }}
            placeholder="Filtrar cadernos NotebookLM por título ou pasta..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </div>
        <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
          {total.toLocaleString('pt-BR')} caderno(s)
        </span>
      </div>

      {loading ? (
        <LoadingState label="Carregando cadernos do NotebookLM..." />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadNotebooks()} />
      ) : notebooks.length === 0 ? (
        <EmptyState
          title="Nenhum caderno NotebookLM importado"
          description="Envie um ZIP do Google Takeout contendo pastas do NotebookLM em 'Importar backups de IAs' para catalogar cadernos, fontes e artefatos gerados."
        />
      ) : (
        <>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Caderno NotebookLM</th>
                  <th className="px-4 py-3">Pasta / Origem</th>
                  <th className="px-4 py-3 text-right">Fontes</th>
                  <th className="px-4 py-3 text-right">Artefatos</th>
                  <th className="px-4 py-3 text-right">Importado em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {notebooks.map((nb) => (
                  <tr key={nb.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => void openNotebookDetail(nb.id)}
                        className="flex items-start gap-2.5 text-left group"
                      >
                        <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 group-hover:text-blue-600" />
                        <div>
                          <p className="font-medium text-slate-900 group-hover:text-blue-700 dark:text-slate-100 dark:group-hover:text-blue-300">
                            {nb.title}
                          </p>
                          {nb.description && (
                            <p className="mt-0.5 line-clamp-1 text-xs text-slate-500 dark:text-slate-400">
                              {nb.description}
                            </p>
                          )}
                        </div>
                      </button>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {nb.folder_path || 'NotebookLM'}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                      {nb.source_count}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                      {nb.artifact_count}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {formatDateTimeBR(nb.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono tabular-nums">
                Página {page} de {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Anterior</span>
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <span>Próxima</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <Modal
        open={Boolean(detailNotebook) || detailLoading}
        onClose={() => setDetailNotebook(null)}
        title={detailNotebook?.title ?? 'Carregando caderno...'}
        maxWidthClass="max-w-4xl"
      >
        {detailLoading ? (
          <LoadingState label="Carregando fontes e artefatos do caderno..." />
        ) : detailNotebook ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <span>{ORIGIN_LABELS[detailNotebook.origin_type]}</span>
              <span aria-hidden="true">·</span>
              <span>{VALIDATION_LABELS[detailNotebook.validation_status]}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{detailNotebook.folder_path}</span>
              {detailNotebook.zip_sha256 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">ZIP {shortHash(detailNotebook.zip_sha256)}</span>
                </>
              )}
            </div>

            {/* Fontes do Caderno */}
            <section className="space-y-3">
              <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <FileText className="h-4 w-4 text-slate-400" />
                <span>Fontes do caderno ({detailNotebook.sources?.length ?? 0})</span>
              </h3>

              {!detailNotebook.sources || detailNotebook.sources.length === 0 ? (
                <p className="text-xs text-slate-500">Nenhuma fonte registrada neste caderno.</p>
              ) : (
                <div className="space-y-3">
                  {detailNotebook.sources.map((src) => (
                    <div
                      key={src.id}
                      className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/50"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100">{src.title}</p>
                          <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                            {src.source_type} · {formatBytes(src.file_size_bytes)}
                            {src.sha256_hash ? ` · ${shortHash(src.sha256_hash)}` : ''}
                            {src.is_chunked ? ` · ${src.chunk_count} blocos reassemblados` : ''}
                          </p>
                        </div>
                        {src.storage_object_key && (
                          <button
                            type="button"
                            disabled={downloadingKey === src.storage_object_key}
                            onClick={() => void handleDownload(src.storage_object_key!, src.title)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Baixar original</span>
                          </button>
                        )}
                      </div>

                      {src.limitation_note && (
                        <p className="mt-2 rounded bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                          {src.limitation_note}
                        </p>
                      )}

                      {src.extracted_text && (
                        <pre className="mt-3 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50/70 p-3 font-sans text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                          {src.extracted_text}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Artefatos Gerados */}
            <section className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
              <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Sparkles className="h-4 w-4 text-slate-400" />
                <span>Artefatos gerados ({detailNotebook.artifacts?.length ?? 0})</span>
              </h3>

              {!detailNotebook.artifacts || detailNotebook.artifacts.length === 0 ? (
                <p className="text-xs text-slate-500">Nenhum artefato gerado encontrado neste caderno.</p>
              ) : (
                <div className="space-y-3">
                  {detailNotebook.artifacts.map((art) => (
                    <div
                      key={art.id}
                      className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/50"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <p className="font-medium text-slate-900 dark:text-slate-100">{art.title}</p>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {art.artifact_type} · {ORIGIN_LABELS[art.origin_type]} ·{' '}
                            {VALIDATION_LABELS[art.validation_status]}
                          </p>
                        </div>
                        {art.storage_object_key && (
                          <button
                            type="button"
                            disabled={downloadingKey === art.storage_object_key}
                            onClick={() => void handleDownload(art.storage_object_key!, art.title)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Baixar artefato</span>
                          </button>
                        )}
                      </div>
                      {art.content_text && (
                        <pre className="mt-3 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50/70 p-3 font-sans text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                          {art.content_text}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
