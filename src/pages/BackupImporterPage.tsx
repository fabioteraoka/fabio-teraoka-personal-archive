import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileUp,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest, downloadPrivateBackupObject } from '../services/apiClient';
import { getCurrentIdToken } from '../services/firebaseClient';
import { analyzeBackupPackage } from '../shared/backup/adapters';
import { sha256FileIncremental } from '../shared/backup/sha256Stream';
import type {
  BackupOriginSelection,
  BackupPreAnalysis,
  NormalizedArchiveDocument,
  NormalizedAttachmentRef,
  NormalizedConversation,
  NormalizedNotebook,
} from '../shared/backup/types';
import { createBlobRandomAccessSource } from '../shared/backup/zipReader';
import type { BackupImportBatchRecord, Category, Project } from '../types/archive';
import {
  AI_PLATFORM_LABELS,
  BACKUP_BATCH_STATUS_LABELS,
  formatBytes,
  formatDateTimeBR,
  shortHash,
} from '../utilities/formatters';

interface StorageReadinessResponse {
  ready: boolean;
  provider: 'gcs' | 'unconfigured';
  bucketName: string | null;
  maxBackupZipMb: number;
  blockerCode: string | null;
  blockerMessage: string | null;
}

interface UploadSessionResponse {
  sessionId: string;
  objectKey: string;
  expectedSizeBytes: number;
  zipSha256: string;
  committedBytes: number;
  completed: boolean;
  verified: boolean;
  uploadSessionExpired?: boolean;
  chunkSizeRecommendedBytes: number;
}

interface ExtractSummaryResponse {
  sessionId: string;
  adapterVersion: string;
  detectedOrigin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
  preAnalysis: BackupPreAnalysis;
  filePreserved: {
    preserved: boolean;
    provider: 'gcs' | 'unconfigured';
    storageObjectKey: string | null;
    verifiedAt: string | null;
    sizeBytes: number;
  };
  counts: {
    conversations: number;
    messages: number;
    notebooks: number;
    notebookSources: number;
    notebookArtifacts: number;
    documents: number;
    attachments: number;
  };
  securityIgnoredFiles: Array<{ path: string; reason: string }>;
  unrecognizedFiles: string[];
  skippedFiles: string[];
  warnings: string[];
  errors: Array<{ itemKey: string; message: string }>;
}

const ORIGIN_OPTIONS: Array<{ value: BackupOriginSelection; label: string }> = [
  { value: 'auto', label: 'Detecção automática' },
  { value: 'chatgpt', label: 'ChatGPT (OpenAI)' },
  { value: 'grok', label: 'Grok (xAI)' },
  { value: 'google_takeout', label: 'Google Takeout (Gemini e NotebookLM)' },
  { value: 'claude', label: 'Claude (adaptador futuro)' },
];

export function BackupImporterPage() {
  const [storageStatus, setStorageStatus] = useState<StorageReadinessResponse | null>(null);
  const [batches, setBatches] = useState<BackupImportBatchRecord[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Selected ZIP & local streaming pre-analysis
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedOrigin, setSelectedOrigin] = useState<BackupOriginSelection>('auto');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [hashProgress, setHashProgress] = useState<{ done: number; total: number } | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [preAnalysis, setPreAnalysis] = useState<BackupPreAnalysis | null>(null);

  // Active execution state
  const [runningBatchId, setRunningBatchId] = useState<string | null>(null);
  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [commitProgress, setCommitProgress] = useState<{ done: number; total: number } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runFeedback, setRunFeedback] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const pauseRequestedRef = useRef(false);

  // Report modal
  const [reportBatch, setReportBatch] = useState<BackupImportBatchRecord | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statusRes, batchesRes, catRes, projRes] = await Promise.all([
        apiRequest<StorageReadinessResponse>('/api/backup-imports/storage-status').catch((err) => ({
          ready: false,
          provider: 'unconfigured' as const,
          bucketName: null,
          maxBackupZipMb: 2048,
          blockerCode: 'STORAGE_CHECK_FAILED',
          blockerMessage:
            err instanceof Error
              ? err.message
              : 'Não foi possível verificar o Google Cloud Storage privado.',
        })),
        apiRequest<{ items: BackupImportBatchRecord[] }>('/api/backup-batches'),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
      ]);
      setStorageStatus(statusRes);
      setBatches(batchesRes.items);
      setCategories(catRes.items.filter((c) => !c.is_archived));
      setProjects(projRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar importador de backups.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  const runLocalPreAnalysis = useCallback(
    async (file: File, originChoice: BackupOriginSelection, cachedSha?: string) => {
      setAnalyzing(true);
      setAnalysisError(null);
      setRunError(null);
      setRunFeedback(null);
      try {
        let zipSha = cachedSha;
        if (!zipSha) {
          setHashProgress({ done: 0, total: file.size });
          zipSha = await sha256FileIncremental(file, (done, total) => {
            setHashProgress({ done, total });
          });
        }
        const source = createBlobRandomAccessSource(file);
        const { preAnalysis: result } = await analyzeBackupPackage({
          source,
          zipFilename: file.name,
          zipSha256: zipSha,
          selectedOrigin: originChoice,
        });
        setPreAnalysis(result);
      } catch (err) {
        setPreAnalysis(null);
        setAnalysisError(
          err instanceof Error
            ? err.message
            : 'Não foi possível inspecionar o arquivo ZIP selecionado.'
        );
      } finally {
        setAnalyzing(false);
        setHashProgress(null);
      }
    },
    []
  );

  const handleFileChange = (file: File | null) => {
    setSelectedFile(file);
    setPreAnalysis(null);
    setAnalysisError(null);
    setRunError(null);
    setRunFeedback(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setAnalysisError('Selecione um arquivo compactado .zip exportado pelo ChatGPT, Grok ou Google Takeout.');
      return;
    }
    void runLocalPreAnalysis(file, selectedOrigin);
  };

  const handleOriginChange = (nextOrigin: BackupOriginSelection) => {
    setSelectedOrigin(nextOrigin);
    if (selectedFile && selectedFile.name.toLowerCase().endsWith('.zip')) {
      void runLocalPreAnalysis(selectedFile, nextOrigin, preAnalysis?.zipSha256);
    }
  };

  const matchingCompletedBatch = preAnalysis
    ? batches.find(
        (b) =>
          b.zip_sha256 === preAnalysis.zipSha256 &&
          (b.status === 'completed' || b.status === 'completed_with_warnings')
      )
    : undefined;

  const matchingResumableBatch = preAnalysis
    ? batches.find(
        (b) =>
          b.zip_sha256 === preAnalysis.zipSha256 &&
          (b.status === 'paused' ||
            b.status === 'uploading' ||
            b.status === 'processing' ||
            b.status === 'awaiting_gcs_verification')
      )
    : undefined;

  const handlePauseToggle = () => {
    pauseRequestedRef.current = true;
    setIsPaused(true);
  };

  const handleDownloadObject = async (objectKey: string, filename: string) => {
    setDownloadingKey(objectKey);
    try {
      await downloadPrivateBackupObject(objectKey, filename);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Erro ao baixar arquivo do GCS.');
    } finally {
      setDownloadingKey(null);
    }
  };

  const startOrResumeImport = async (forceNewBatch = false) => {
    if (!selectedFile || !preAnalysis) return;
    if (!storageStatus?.ready) {
      setRunError(
        storageStatus?.blockerMessage ||
          'Google Cloud Storage privado não configurado. Configure GCS_BUCKET_NAME antes de iniciar a importação.'
      );
      return;
    }
    if (!preAnalysis.compatibleForAutoImport) {
      setRunError(
        'Este pacote ainda não possui extrator automático habilitado ou teve origem inconclusiva.'
      );
      return;
    }

    const token = await getCurrentIdToken();
    if (!token) {
      setRunError('Autenticação Google obrigatória para enviar arquivos ao GCS privado.');
      return;
    }

    pauseRequestedRef.current = false;
    setIsPaused(false);
    setRunError(null);
    setRunFeedback(null);
    setUploadProgress(null);
    setCommitProgress(null);

    let batchId: string | null = null;
    try {
      setStageLabel('Registrando lote persistente no Firestore...');
      const batchRes = await apiRequest<{
        item: BackupImportBatchRecord;
        duplicateCompleted: boolean;
        resumable: boolean;
      }>('/api/backup-batches', {
        method: 'POST',
        body: JSON.stringify({
          zip_filename: preAnalysis.zipFilename,
          zip_size_bytes: preAnalysis.zipSizeBytes,
          zip_sha256: preAnalysis.zipSha256,
          detected_origin: preAnalysis.detectedOrigin,
          selected_origin: selectedOrigin,
          detected_platforms: preAnalysis.detectedPlatforms,
          status: 'uploading',
          category_id: selectedCategoryId || null,
          project_id: selectedProjectId || null,
          storage_provider: 'gcs',
          force_new_batch: forceNewBatch,
          counts: {
            analyzedEntries: preAnalysis.totalEntries,
            securityIgnoredCount: preAnalysis.securityIgnoredFiles.length,
          },
          security_ignored_files: preAnalysis.securityIgnoredFiles,
          unrecognized_files: preAnalysis.unrecognizedFiles,
          warnings: preAnalysis.warnings,
        }),
      });

      if (batchRes.duplicateCompleted && !forceNewBatch) {
        setReportBatch(batchRes.item);
        setRunFeedback(
          'Este mesmo ZIP (SHA-256 idêntico) já foi importado anteriormente. Nenhuma duplicação foi gerada.'
        );
        return;
      }

      const activeBatch = batchRes.item;
      batchId = activeBatch.id;
      setRunningBatchId(batchId);

      // 1. Verificar se já existe sessão ativa para retomar ou criar nova sessão GCS resumable
      let session: UploadSessionResponse | null = null;
      if (activeBatch.upload_session_id) {
        try {
          const existingSession = await apiRequest<UploadSessionResponse>(
            `/api/backup-imports/sessions/${activeBatch.upload_session_id}`
          );
          if (existingSession.zipSha256 === preAnalysis.zipSha256) {
            if (existingSession.uploadSessionExpired && !existingSession.verified && !existingSession.completed) {
              session = await apiRequest<UploadSessionResponse>(
                `/api/backup-imports/sessions/${existingSession.sessionId}/recover-upload`,
                { method: 'POST' }
              );
            } else {
              session = existingSession;
            }
          }
        } catch {
          // Sessão ausente no servidor; criar nova sessão preservando batchId e completedExternalKeys
          session = null;
        }
      }

      if (!session) {
        session = await apiRequest<UploadSessionResponse>('/api/backup-imports/sessions', {
          method: 'POST',
          body: JSON.stringify({
            originalFilename: preAnalysis.zipFilename,
            mimeType: selectedFile.type || 'application/zip',
            expectedSizeBytes: selectedFile.size,
            zipSha256: preAnalysis.zipSha256,
            originSelection: selectedOrigin,
          }),
        });

        await apiRequest(`/api/backup-batches/${batchId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'uploading',
            upload_session_id: session.sessionId,
            storage_object_key: session.objectKey,
            storage_provider: 'gcs',
          }),
        });
      }

      let activeSession: UploadSessionResponse = session;

      // 2. Upload em blocos de 4 MiB retomável
      const chunkSize = activeSession.chunkSizeRecommendedBytes || 4 * 1024 * 1024;
      let offset = activeSession.committedBytes;
      let rotatedOnce = false;
      setUploadProgress({ done: offset, total: selectedFile.size });

      if (!activeSession.verified) {
        if (!activeSession.completed) {
          setStageLabel('Enviando ZIP original em chunks para o Google Cloud Storage privado...');
          while (offset < selectedFile.size) {
            if (pauseRequestedRef.current) {
              await apiRequest(`/api/backup-batches/${batchId}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  status: 'paused',
                  upload_committed_bytes: offset,
                }),
              });
              setRunFeedback('Envio pausado com segurança. Selecione o mesmo arquivo para retomar do byte atual.');
              await loadInitialData();
              return;
            }

            const end = Math.min(selectedFile.size, offset + chunkSize);
            const slice = selectedFile.slice(offset, end);
            const currentToken = (await getCurrentIdToken()) ?? token;
            const res = await fetch(`/api/backup-imports/sessions/${activeSession.sessionId}/chunk`, {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${currentToken}`,
                'Content-Type': 'application/octet-stream',
                'Content-Range': `bytes ${offset}-${end - 1}/${selectedFile.size}`,
              },
              body: slice,
            });

            if (res.status === 410 && !rotatedOnce) {
              rotatedOnce = true;
              const recovered: UploadSessionResponse = await apiRequest<UploadSessionResponse>(
                `/api/backup-imports/sessions/${activeSession.sessionId}/recover-upload`,
                { method: 'POST' }
              );
              activeSession = recovered;
              offset = recovered.committedBytes;
              setUploadProgress({ done: offset, total: selectedFile.size });
              continue;
            }

            if (!res.ok) {
              const errJson = (await res.json().catch(() => ({}))) as { message?: string };
              throw new Error(errJson.message || `Falha no envio de chunk (${res.status}).`);
            }

            const chunkResult = (await res.json()) as {
              committedBytes: number;
              completed: boolean;
            };
            offset = chunkResult.committedBytes;
            setUploadProgress({ done: offset, total: selectedFile.size });
          }

          await apiRequest(`/api/backup-batches/${batchId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              status: 'awaiting_gcs_verification',
              upload_committed_bytes: selectedFile.size,
            }),
          });
        }

        setStageLabel('Validando objeto persistido no Google Cloud Storage...');
        const completedSession = await apiRequest<{
          sessionId: string;
          verified: boolean;
          objectKey: string;
          verifiedObject: { verifiedAt?: string | null } | null;
        }>(`/api/backup-imports/sessions/${activeSession.sessionId}/complete`, {
          method: 'POST',
        });

        await apiRequest(`/api/backup-batches/${batchId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'processing',
            storage_object_key: completedSession.objectKey,
            gcs_verified_at: completedSession.verifiedObject?.verifiedAt ?? new Date().toISOString(),
          }),
        });
      }

      // 3. Extração por Range no servidor a partir do objeto GCS verificado
      setStageLabel('Extraindo e normalizando conteúdo diretamente do ZIP privado no GCS...');
      const extracted = await apiRequest<ExtractSummaryResponse>(
        `/api/backup-imports/sessions/${activeSession.sessionId}/extract`,
        {
          method: 'POST',
          body: JSON.stringify({
            overrideOrigin: selectedOrigin === 'auto' ? undefined : selectedOrigin,
            preserveAttachmentsInGcs: true,
            includeInlinePayload: false,
          }),
        }
      );

      const totalPlanned =
        extracted.counts.conversations +
        extracted.counts.notebooks +
        extracted.counts.documents +
        extracted.counts.attachments;

      await apiRequest(`/api/backup-batches/${batchId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'processing',
          adapter_version: extracted.adapterVersion,
          detected_origin: extracted.detectedOrigin,
          total_items_planned: totalPlanned,
          security_ignored_files: extracted.securityIgnoredFiles,
          unrecognized_files: extracted.unrecognizedFiles,
          warnings: extracted.warnings,
        }),
      });

      // 4. Gravação paginada e idempotente em lotes pequenos no Firestore
      let committedItems = 0;
      setCommitProgress({ done: 0, total: totalPlanned });

      const commitKind = async <TItem,>(
        kind: 'conversations' | 'notebooks' | 'documents' | 'attachments',
        totalOfKind: number,
        payloadField: string
      ) => {
        const sliceLimit = kind === 'conversations' ? 12 : 25;
        let kindOffset = 0;
        while (kindOffset < totalOfKind) {
          if (pauseRequestedRef.current) {
            await apiRequest(`/api/backup-batches/${batchId}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: 'paused' }),
            });
            throw new Error('IMPORT_PAUSED_BY_USER');
          }

          const sliceRes = await apiRequest<{
            items: TItem[];
            total: number;
            hasMore: boolean;
          }>(
            `/api/backup-imports/sessions/${activeSession.sessionId}/items?kind=${kind}&offset=${kindOffset}&limit=${sliceLimit}`
          );

          if (sliceRes.items.length === 0) break;

          await apiRequest(`/api/backup-batches/${batchId}/commit-normalized`, {
            method: 'POST',
            body: JSON.stringify({
              category_id: selectedCategoryId || null,
              project_id: selectedProjectId || null,
              [payloadField]: sliceRes.items,
            }),
          });

          kindOffset += sliceRes.items.length;
          committedItems += sliceRes.items.length;
          setCommitProgress({ done: committedItems, total: totalPlanned });
        }
      };

      setStageLabel('Gravando conversas, ramos, cadernos, documentos e anexos no Firestore...');
      await commitKind<NormalizedConversation>(
        'conversations',
        extracted.counts.conversations,
        'conversations'
      );
      await commitKind<NormalizedNotebook>('notebooks', extracted.counts.notebooks, 'notebooks');
      await commitKind<NormalizedArchiveDocument>(
        'documents',
        extracted.counts.documents,
        'documents'
      );
      await commitKind<NormalizedAttachmentRef>(
        'attachments',
        extracted.counts.attachments,
        'attachments'
      );

      // 5. Finalizar lote com status preciso
      const hasWarningsOrErrors =
        extracted.warnings.length > 0 ||
        extracted.errors.length > 0 ||
        extracted.securityIgnoredFiles.length > 0 ||
        extracted.unrecognizedFiles.length > 0;

      const finalStatus = hasWarningsOrErrors ? 'completed_with_warnings' : 'completed';
      const finalRes = await apiRequest<{ item: BackupImportBatchRecord }>(
        `/api/backup-batches/${batchId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: finalStatus,
            errors: extracted.errors,
            finished_at: new Date().toISOString(),
          }),
        }
      );

      setReportBatch(finalRes.item);
      setRunFeedback(
        `Importação concluída (${finalRes.item.counts.conversationsImported} conversas, ${finalRes.item.counts.notebooksImported} cadernos NotebookLM, ${finalRes.item.counts.documentsImported} documentos).`
      );
      await loadInitialData();
    } catch (err) {
      if (err instanceof Error && err.message === 'IMPORT_PAUSED_BY_USER') {
        setRunFeedback('Importação pausada. Os itens já gravados foram preservados e podem ser retomados sem duplicação.');
        await loadInitialData();
      } else {
        const msg = err instanceof Error ? err.message : 'Erro durante a importação do backup.';
        setRunError(msg);
        if (batchId) {
          await apiRequest(`/api/backup-batches/${batchId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              status: 'failed',
              errors: [{ itemKey: 'pipeline', message: msg }],
            }),
          }).catch(() => undefined);
        }
        await loadInitialData();
      }
    } finally {
      setRunningBatchId(null);
      setStageLabel(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Importar backups de IAs
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Importação segura em streaming de exportações do ChatGPT, Grok e Google Takeout (Gemini e NotebookLM) com preservação original no GCS privado.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadInitialData()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Atualizar status</span>
        </button>
      </div>

      {/* Status do GCS privado */}
      {storageStatus && (
        <div
          className={`rounded-xl border px-5 py-4 ${
            storageStatus.ready
              ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/20'
              : 'border-amber-200 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20'
          }`}
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              {storageStatus.ready ? (
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
              )}
              <div className="text-sm">
                <p className="font-medium text-slate-900 dark:text-slate-100">
                  {storageStatus.ready
                    ? 'Armazenamento privado Google Cloud Storage operacional'
                    : 'Bloqueio explícito: Google Cloud Storage privado não configurado'}
                </p>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                  {storageStatus.ready
                    ? `Bucket ${storageStatus.bucketName} · Limite configurado: ${storageStatus.maxBackupZipMb} MB · Upload retomável em blocos de 4 MiB.`
                    : storageStatus.blockerMessage ||
                      'Configure GCS_BUCKET_NAME e credenciais GCP com permissão Storage Object Admin. Você ainda pode realizar pré-análise local do ZIP.'}
                </p>
              </div>
            </div>
            {storageStatus.blockerCode && (
              <span className="font-mono text-xs text-amber-800 dark:text-amber-300 shrink-0">
                {storageStatus.blockerCode}
              </span>
            )}
          </div>
        </div>
      )}

      {runError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          {runError}
        </div>
      )}

      {runFeedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
          {runFeedback}
        </div>
      )}

      {/* Área de Seleção e Pré-Análise */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Arquivo de backup (.zip) — suporte a arquivos acima de 1 GB via leitura incremental
            </label>
            <div className="mt-2 flex flex-col gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700 dark:bg-slate-900/40">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                  {selectedFile ? selectedFile.name : 'Nenhum arquivo ZIP selecionado'}
                </p>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {selectedFile
                    ? formatBytes(selectedFile.size)
                    : 'ChatGPT, Grok ou Google Takeout (Gemini + NotebookLM)'}
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 whitespace-nowrap shrink-0">
                <FileUp className="h-4 w-4" />
                <span>Selecionar ZIP</span>
                <input
                  type="file"
                  accept=".zip,application/zip"
                  disabled={Boolean(runningBatchId)}
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Origem do backup
            </label>
            <select
              value={selectedOrigin}
              disabled={analyzing || Boolean(runningBatchId)}
              onChange={(e) => handleOriginChange(e.target.value as BackupOriginSelection)}
              className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              {ORIGIN_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Padrão automático identifica o formato pelo diretório central do ZIP.
            </p>
          </div>
        </div>

        {analyzing && (
          <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
              <span>Calculando SHA-256 incremental e inspecionando diretório central do ZIP...</span>
              {hashProgress && (
                <span className="font-mono tabular-nums">
                  {formatBytes(hashProgress.done)} / {formatBytes(hashProgress.total)}
                </span>
              )}
            </div>
            {hashProgress && hashProgress.total > 0 && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{
                    width: `${Math.min(100, Math.round((hashProgress.done / hashProgress.total) * 100))}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

        {analysisError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
            {analysisError}
          </div>
        )}

        {preAnalysis && (
          <div className="space-y-5 border-t border-slate-200 pt-5 dark:border-slate-800">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Pré-análise do pacote
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Origem: {AI_PLATFORM_LABELS[preAnalysis.detectedOrigin] ?? preAnalysis.detectedOrigin} · Confiança: {preAnalysis.confidence} · Plataformas: {preAnalysis.detectedPlatforms.map((p) => AI_PLATFORM_LABELS[p] ?? p).join(', ')}
                </p>
              </div>
              <div className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                SHA-256: {shortHash(preAnalysis.zipSha256)}
              </div>
            </div>

            {/* Métricas estimadas em tabela tabular sem cartões aninhados */}
            <dl className="grid grid-cols-2 gap-4 border-y border-slate-200 py-4 sm:grid-cols-4 dark:border-slate-800">
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Entradas no ZIP</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {preAnalysis.totalEntries.toLocaleString('pt-BR')}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Conversas / Mensagens est.</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {preAnalysis.estimatedCounts.conversations.toLocaleString('pt-BR')} /{' '}
                  {preAnalysis.estimatedCounts.messages.toLocaleString('pt-BR')}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Cadernos / Fontes NotebookLM</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {preAnalysis.estimatedCounts.notebooks.toLocaleString('pt-BR')} /{' '}
                  {preAnalysis.estimatedCounts.notebookSources.toLocaleString('pt-BR')}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500 dark:text-slate-400">Anexos / Documentos est.</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {preAnalysis.estimatedCounts.attachments.toLocaleString('pt-BR')} /{' '}
                  {preAnalysis.estimatedCounts.documents.toLocaleString('pt-BR')}
                </dd>
              </div>
            </dl>

            {/* Razões e notas de compatibilidade */}
            {(preAnalysis.detectionReasons.length > 0 || preAnalysis.compatibilityNotes.length > 0) && (
              <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                {preAnalysis.detectionReasons.map((reason, idx) => (
                  <li key={`reason-${idx}`}>• {reason}</li>
                ))}
                {preAnalysis.compatibilityNotes.map((note, idx) => (
                  <li key={`note-${idx}`}>• {note}</li>
                ))}
              </ul>
            )}

            {/* Arquivos sensíveis bloqueados por segurança */}
            {preAnalysis.securityIgnoredFiles.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/25 dark:text-amber-200">
                <p className="font-semibold">
                  Arquivos sensíveis bloqueados da ingestão ({preAnalysis.securityIgnoredFiles.length})
                </p>
                <ul className="mt-1.5 space-y-1 font-mono">
                  {preAnalysis.securityIgnoredFiles.slice(0, 10).map((f) => (
                    <li key={f.path}>
                      {f.path} — {f.reason}
                    </li>
                  ))}
                  {preAnalysis.securityIgnoredFiles.length > 10 && (
                    <li>… e mais {preAnalysis.securityIgnoredFiles.length - 10} arquivo(s)</li>
                  )}
                </ul>
              </div>
            )}

            {/* Avisos e arquivos não reconhecidos */}
            {(preAnalysis.warnings.length > 0 || preAnalysis.unrecognizedFiles.length > 0) && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                {preAnalysis.warnings.map((w, idx) => (
                  <p key={`warn-${idx}`} className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span>{w}</span>
                  </p>
                ))}
                {preAnalysis.unrecognizedFiles.length > 0 && (
                  <p className="mt-1.5 font-mono text-slate-500">
                    Arquivos não reconhecidos preservados sem forçar conversão ({preAnalysis.unrecognizedFiles.length}):{' '}
                    {preAnalysis.unrecognizedFiles.slice(0, 6).join(', ')}
                    {preAnalysis.unrecognizedFiles.length > 6 ? '…' : ''}
                  </p>
                )}
              </div>
            )}

            {/* Duplicidade por SHA-256 ou lote retomável */}
            {matchingCompletedBatch && (
              <div className="flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50/70 p-3.5 text-xs text-blue-900 sm:flex-row sm:items-center sm:justify-between dark:border-blue-900/50 dark:bg-blue-950/25 dark:text-blue-200">
                <span>
                  Este arquivo já foi importado anteriormente em{' '}
                  {formatDateTimeBR(matchingCompletedBatch.finished_at ?? matchingCompletedBatch.started_at)} (lote{' '}
                  {matchingCompletedBatch.id}).
                </span>
                <button
                  type="button"
                  onClick={() => setReportBatch(matchingCompletedBatch)}
                  className="font-semibold underline whitespace-nowrap shrink-0"
                >
                  Ver relatório anterior
                </button>
              </div>
            )}

            {matchingResumableBatch && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/25 dark:text-amber-200">
                Existe um lote interrompido/pausado para este SHA-256 ({formatBytes(matchingResumableBatch.upload_committed_bytes)} enviados,{' '}
                {matchingResumableBatch.completed_items_count} itens gravados). Ao confirmar abaixo, o processo retomará do ponto onde parou sem duplicar registros.
              </div>
            )}

            {/* Vinculação opcional e botão de confirmação */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Categoria padrão para este lote (opcional)
                </label>
                <select
                  value={selectedCategoryId}
                  disabled={Boolean(runningBatchId)}
                  onChange={(e) => setSelectedCategoryId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Sem categoria fixa</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code ? `${c.code} — ${c.name}` : c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Projeto padrão para este lote (opcional)
                </label>
                <select
                  value={selectedProjectId}
                  disabled={Boolean(runningBatchId)}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Nenhum projeto vinculado</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {runningBatchId && (
              <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/40 p-4 dark:border-blue-900/50 dark:bg-blue-950/20">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                    {stageLabel || 'Processando lote...'}
                  </p>
                  <button
                    type="button"
                    onClick={handlePauseToggle}
                    disabled={isPaused}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>{isPaused ? 'Pausando...' : 'Pausar'}</span>
                  </button>
                </div>

                {uploadProgress && uploadProgress.total > 0 && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      <span>Upload ao GCS</span>
                      <span>
                        {formatBytes(uploadProgress.done)} / {formatBytes(uploadProgress.total)}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className="h-full bg-blue-600 transition-all"
                        style={{
                          width: `${Math.min(100, Math.round((uploadProgress.done / uploadProgress.total) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {commitProgress && commitProgress.total > 0 && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      <span>Gravação no Firestore</span>
                      <span>
                        {commitProgress.done.toLocaleString('pt-BR')} /{' '}
                        {commitProgress.total.toLocaleString('pt-BR')}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div
                        className="h-full bg-emerald-600 transition-all"
                        style={{
                          width: `${Math.min(100, Math.round((commitProgress.done / commitProgress.total) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
              {matchingCompletedBatch && (
                <button
                  type="button"
                  disabled={!storageStatus?.ready || !preAnalysis.compatibleForAutoImport || Boolean(runningBatchId)}
                  onClick={() => void startOrResumeImport(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Reimportar idempotente (somente pendentes)</span>
                </button>
              )}
              <button
                type="button"
                disabled={
                  !storageStatus?.ready ||
                  !preAnalysis.compatibleForAutoImport ||
                  Boolean(runningBatchId) ||
                  Boolean(matchingCompletedBatch)
                }
                onClick={() => void startOrResumeImport(false)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                {matchingResumableBatch ? (
                  <>
                    <Play className="h-4 w-4" />
                    <span>Retomar importação segura</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Confirmar e importar backup</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Histórico persistente de lotes */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Histórico de lotes de backup ({batches.length})
        </h3>

        {loading ? (
          <LoadingState label="Carregando lotes de importação..." />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void loadInitialData()} />
        ) : batches.length === 0 ? (
          <EmptyState
            title="Nenhum lote de backup importado ainda"
            description="Selecione um arquivo .zip exportado do ChatGPT, Grok ou Google Takeout acima para fazer a pré-análise e iniciar a preservação segura."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Arquivo ZIP e origem</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Itens importados</th>
                  <th className="px-4 py-3">SHA-256</th>
                  <th className="px-4 py-3 text-right">Tamanho</th>
                  <th className="px-4 py-3 text-right">Iniciado em</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {batches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3.5">
                      <div className="flex items-start gap-2.5">
                        <Archive className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                            {b.zip_filename}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {AI_PLATFORM_LABELS[b.detected_origin] ?? b.detected_origin}
                            {b.storage_object_key ? ' · GCS privado verificado' : ' · Sem objeto GCS'}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <span
                        className={
                          b.status === 'failed' || b.status === 'blocked_gcs_unconfigured'
                            ? 'font-medium text-rose-700 dark:text-rose-400'
                            : b.status === 'completed'
                              ? 'font-medium text-emerald-700 dark:text-emerald-400'
                              : b.status === 'completed_with_warnings' || b.status === 'paused'
                                ? 'font-medium text-amber-700 dark:text-amber-400'
                                : 'font-medium text-blue-700 dark:text-blue-400'
                        }
                      >
                        {BACKUP_BATCH_STATUS_LABELS[b.status] ?? b.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-xs tabular-nums text-slate-600 dark:text-slate-300">
                      {b.counts.conversationsImported} conv · {b.counts.notebooksImported} cad ·{' '}
                      {b.counts.documentsImported} docs · {b.counts.attachmentsPreserved} anexos
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {shortHash(b.zip_sha256)}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {formatBytes(b.zip_size_bytes)}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {formatDateTimeBR(b.started_at)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setReportBatch(b)}
                          className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                        >
                          Relatório
                        </button>
                        {b.storage_object_key && (
                          <button
                            type="button"
                            disabled={downloadingKey === b.storage_object_key}
                            onClick={() =>
                              void handleDownloadObject(b.storage_object_key!, b.zip_filename)
                            }
                            aria-label={`Baixar ZIP original ${b.zip_filename}`}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          >
                            <Download className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Modal de relatório detalhado do lote */}
      <Modal
        open={Boolean(reportBatch)}
        onClose={() => setReportBatch(null)}
        title={`Relatório do lote — ${reportBatch?.zip_filename ?? ''}`}
        maxWidthClass="max-w-3xl"
      >
        {reportBatch && (
          <div className="space-y-5 text-sm">
            <dl className="grid gap-3 rounded-lg bg-slate-50 p-4 text-xs sm:grid-cols-2 dark:bg-slate-900/60">
              <div>
                <dt className="text-slate-500">Status</dt>
                <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                  {BACKUP_BATCH_STATUS_LABELS[reportBatch.status] ?? reportBatch.status}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Origem e versão do adaptador</dt>
                <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                  {AI_PLATFORM_LABELS[reportBatch.detected_origin] ?? reportBatch.detected_origin} (
                  {reportBatch.adapter_version ?? 'pré-análise'})
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">SHA-256 do pacote</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900 dark:text-slate-100">
                  {reportBatch.zip_sha256}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Chave no GCS privado</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900 dark:text-slate-100">
                  {reportBatch.storage_object_key ?? 'Não preservado'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Iniciado em</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDateTimeBR(reportBatch.started_at)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Finalizado em</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDateTimeBR(reportBatch.finished_at)}
                </dd>
              </div>
            </dl>

            <dl className="grid grid-cols-2 gap-3 border-y border-slate-200 py-4 text-xs sm:grid-cols-4 dark:border-slate-800">
              <div>
                <dt className="text-slate-500">Conversas / Mensagens</dt>
                <dd className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {reportBatch.counts.conversationsImported} / {reportBatch.counts.messagesImported}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Cadernos / Fontes / Artefatos</dt>
                <dd className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {reportBatch.counts.notebooksImported} / {reportBatch.counts.notebookSourcesImported} /{' '}
                  {reportBatch.counts.notebookArtifactsImported}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Documentos / Anexos GCS</dt>
                <dd className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {reportBatch.counts.documentsImported} / {reportBatch.counts.attachmentsPreserved}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Duplicados / Bloqueados</dt>
                <dd className="mt-1 font-mono text-base font-semibold tabular-nums">
                  {reportBatch.counts.duplicateCount} / {reportBatch.counts.securityIgnoredCount}
                </dd>
              </div>
            </dl>

            {reportBatch.security_ignored_files.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                  Arquivos sensíveis ignorados por política de segurança
                </p>
                <ul className="mt-1.5 max-h-36 overflow-y-auto rounded-lg border border-slate-200 p-3 font-mono text-xs dark:border-slate-800">
                  {reportBatch.security_ignored_files.map((item) => (
                    <li key={item.path} className="py-0.5">
                      {item.path} — {item.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {reportBatch.unrecognized_files.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Arquivos não reconhecidos (não convertidos artificialmente)
                </p>
                <ul className="mt-1.5 max-h-32 overflow-y-auto rounded-lg border border-slate-200 p-3 font-mono text-xs dark:border-slate-800">
                  {reportBatch.unrecognized_files.map((p) => (
                    <li key={p} className="py-0.5">
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {reportBatch.warnings.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Avisos</p>
                <ul className="mt-1.5 space-y-1 text-xs text-slate-600 dark:text-slate-300">
                  {reportBatch.warnings.map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              </div>
            )}

            {reportBatch.errors.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                  Erros registrados
                </p>
                <ul className="mt-1.5 max-h-36 overflow-y-auto rounded-lg border border-rose-200 p-3 font-mono text-xs text-rose-800 dark:border-rose-900/50 dark:text-rose-200">
                  {reportBatch.errors.map((err, i) => (
                    <li key={i} className="py-0.5">
                      {err.itemKey}: {err.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {reportBatch.storage_object_key && (
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadObject(
                      reportBatch.storage_object_key!,
                      reportBatch.zip_filename
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                  <span>Baixar ZIP original do GCS privado</span>
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
