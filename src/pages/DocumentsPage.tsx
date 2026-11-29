import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Archive, Download, Eye, FilePlus2, FileText, Pencil, Trash2, Upload } from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { NotebooksBrowser } from '../components/NotebooksBrowser';
import { apiRequest, downloadPrivateBackupObject } from '../services/apiClient';
import type {
  Category,
  DocumentRecord,
  FilePipelineStage,
  Project,
  SourceKind,
  SourceRecord,
} from '../types/archive';
import {
  formatBytes,
  formatDateBR,
  formatDateTimeBR,
  ORIGIN_LABELS,
  shortHash,
  SOURCE_KIND_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

const PIPELINE_STAGE_LABELS: Record<FilePipelineStage, string> = {
  received: '1/5 Recebido',
  validated: '2/5 Validado (SHA-256)',
  db_registered: '3/5 Registrado no banco',
  gcs_stored: '4/5 Preservado no armazenamento',
  extracted_indexed: '5/5 Extraído e indexado',
  storage_failed: 'Bloqueado · Falha ao preservar arquivo',
};

interface ImporterDescriptor {
  kind: SourceKind;
  label: string;
  acceptedExtensions: string[];
  readyForAutoParse: boolean;
  notes: string;
}

interface DocumentsPageProps {
  initialTab?: 'documents' | 'imports' | 'notebooks';
  onOpenBackupImporter?: () => void;
}

export function DocumentsPage({
  initialTab = 'documents',
  onOpenBackupImporter,
}: DocumentsPageProps = {}) {
  const { systemStatus } = useAuth();
  const [activeTab, setActiveTab] = useState<'documents' | 'imports' | 'notebooks'>(initialTab);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [importers, setImporters] = useState<ImporterDescriptor[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Upload / import modal state
  const [importOpen, setImportOpen] = useState(false);
  const [sourceKind, setSourceKind] = useState<SourceKind>('chatgpt_zip');
  const [importTitle, setImportTitle] = useState('');
  const [importDesc, setImportDesc] = useState('');
  const [importCatId, setImportCatId] = useState('');
  const [importProjId, setImportProjId] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Manual document create / edit modal
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<DocumentRecord | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [docDesc, setDocDesc] = useState('');
  const [docType, setDocType] = useState('manual');
  const [docDate, setDocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [docContent, setDocContent] = useState('');
  const [docSummary, setDocSummary] = useState('');
  const [docCatId, setDocCatId] = useState('');
  const [docProjId, setDocProjId] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);

  // Viewer & delete state
  const [viewingDoc, setViewingDoc] = useState<DocumentRecord | null>(null);
  const [loadingDocDetail, setLoadingDocDetail] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DocumentRecord | null>(null);
  const [deletingDoc, setDeletingDoc] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [docsRes, srcRes, regRes, catRes, projRes] = await Promise.all([
        apiRequest<{ items: DocumentRecord[] }>('/api/documents'),
        apiRequest<{ items: SourceRecord[] }>('/api/sources'),
        apiRequest<{ importers: ImporterDescriptor[] }>('/api/imports/registry'),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
      ]);
      setDocuments(docsRes.items);
      setSources(srcRes.items);
      setImporters(regRes.importers);
      setCategories(catRes.items.filter((c) => !c.is_archived));
      setProjects(projRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar documentos e fontes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleImportSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setUploadError(null);

    if (importTitle.trim().length < 2) {
      setUploadError('Informe um título para o registro de importação.');
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('source_kind', sourceKind);
      formData.append('title', importTitle.trim());
      if (importDesc.trim()) formData.append('description', importDesc.trim());
      if (importCatId) formData.append('category_id', importCatId);
      if (importProjId) formData.append('project_id', importProjId);
      if (selectedFile) formData.append('file', selectedFile);

      const res = await apiRequest<{
        completed: boolean;
        duplicate: boolean;
        source: SourceRecord;
        storageMessage?: string;
      }>('/api/imports/upload', {
        method: 'POST',
        body: formData,
      });

      setImportOpen(false);
      setImportTitle('');
      setImportDesc('');
      setSelectedFile(null);
      setFeedback(
        res.duplicate
          ? 'Arquivo duplicado detectado por SHA-256: o registro original preservado foi mantido sem duplicação.'
          : res.storageMessage
          ? res.storageMessage
          : 'Arquivo validado, hash SHA-256 gerado e preservado no Google Cloud Storage.'
      );
      setActiveTab('imports');
      await loadData();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Falha na importação.');
      void loadData();
    } finally {
      setUploading(false);
    }
  };

  const openCreateDoc = () => {
    setEditingDoc(null);
    setDocTitle('');
    setDocDesc('');
    setDocType('manual');
    setDocDate(new Date().toISOString().slice(0, 10));
    setDocContent('');
    setDocSummary('');
    setDocCatId('');
    setDocProjId('');
    setDocModalOpen(true);
  };

  const openViewDoc = async (docItem: DocumentRecord) => {
    setViewingDoc(docItem);
    setLoadingDocDetail(true);
    try {
      const res = await apiRequest<{ item: DocumentRecord }>(`/api/documents/${docItem.id}`);
      setViewingDoc(res.item);
    } catch {
      // Mantém metadados já carregados se falhar
    } finally {
      setLoadingDocDetail(false);
    }
  };

  const openEditDoc = async (docItem: DocumentRecord) => {
    let target = docItem;
    if (docItem.is_chunked) {
      try {
        const res = await apiRequest<{ item: DocumentRecord }>(`/api/documents/${docItem.id}`);
        target = res.item;
      } catch {
        target = docItem;
      }
    }
    setEditingDoc(target);
    setDocTitle(target.title);
    setDocDesc(target.description ?? '');
    setDocType(target.document_type || 'manual');
    setDocDate(target.document_date ? target.document_date.slice(0, 10) : new Date().toISOString().slice(0, 10));
    setDocContent(target.original_content ?? '');
    setDocSummary(target.summary ?? '');
    setDocCatId(target.category_id ?? '');
    setDocProjId(target.project_id ?? '');
    setViewingDoc(null);
    setDocModalOpen(true);
  };

  const handleCreateOrEditDoc = async (e: FormEvent) => {
    e.preventDefault();
    if (docTitle.trim().length < 2) return;
    setSavingDoc(true);
    try {
      const payload = {
        title: docTitle.trim(),
        description: docDesc.trim() || null,
        original_content: docContent.trim() || null,
        summary: docSummary.trim() || null,
        category_id: docCatId || null,
        project_id: docProjId || null,
        document_type: docType.trim() || 'manual',
        document_date: docDate || null,
        origin_type: editingDoc?.origin_type ?? 'owner_confirmed',
        validation_status: editingDoc?.validation_status ?? 'validated',
        privacy_level: editingDoc?.privacy_level ?? 'private',
      };
      if (editingDoc) {
        await apiRequest(`/api/documents/${editingDoc.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback('Documento atualizado com sucesso.');
      } else {
        await apiRequest('/api/documents', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback('Documento cadastrado com sucesso.');
      }
      setDocModalOpen(false);
      setEditingDoc(null);
      setDocTitle('');
      setDocDesc('');
      setDocContent('');
      setDocSummary('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar documento.');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleConfirmDeleteDoc = async () => {
    if (!deleteTarget) return;
    setDeletingDoc(true);
    try {
      await apiRequest(`/api/documents/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      if (viewingDoc?.id === deleteTarget.id) {
        setViewingDoc(null);
      }
      setFeedback(`Documento "${deleteTarget.title}" excluído.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir documento.');
    } finally {
      setDeletingDoc(false);
    }
  };

  const selectedImporter = importers.find((i) => i.kind === sourceKind);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Documentos e Importação
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Cadastro de documentos, validação de arquivos com SHA-256 e histórico de lotes importados.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenBackupImporter && (
            <button
              type="button"
              onClick={onOpenBackupImporter}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
            >
              <Archive className="h-4 w-4" />
              <span>Importar backups de IAs</span>
            </button>
          )}
          <button
            type="button"
            onClick={openCreateDoc}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <FilePlus2 className="h-4 w-4" />
            <span>Novo documento</span>
          </button>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Upload className="h-4 w-4" />
            <span>Importar arquivo individual</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setActiveTab('documents')}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'documents'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Documentos ({documents.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('notebooks')}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'notebooks'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Cadernos NotebookLM
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('imports')}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'imports'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Fontes e histórico de importações ({sources.length})
        </button>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {activeTab === 'notebooks' ? (
        <NotebooksBrowser />
      ) : loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadData()} />
      ) : activeTab === 'documents' ? (
        documents.length === 0 ? (
          <EmptyState
            title="Nenhum documento cadastrado"
            description="Envie um arquivo na importação ou crie um documento diretamente para manter o histórico organizado por categoria e projeto."
            action={
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Importar primeiro arquivo
              </button>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Documento</th>
                  <th className="px-4 py-3">Categoria / Projeto</th>
                  <th className="px-4 py-3">Integridade SHA-256</th>
                  <th className="px-4 py-3">Origem e validação</th>
                  <th className="px-4 py-3 text-right">Tamanho</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {documents.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => void openViewDoc(doc)}
                        className="flex items-start gap-2.5 text-left group"
                      >
                        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 group-hover:text-blue-600" />
                        <div>
                          <p className="font-medium text-slate-900 group-hover:text-blue-700 dark:text-slate-100 dark:group-hover:text-blue-300">
                            {doc.title}
                          </p>
                          {doc.original_filename && (
                            <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                              {doc.original_filename}
                            </p>
                          )}
                        </div>
                      </button>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300">
                      {doc.category_name || 'Sem categoria'}
                      {doc.project_title ? ` · ${doc.project_title}` : ''}
                    </td>
                    <td className="px-4 py-3.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {shortHash(doc.sha256_hash)}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300">
                      {ORIGIN_LABELS[doc.origin_type]} · {VALIDATION_LABELS[doc.validation_status]}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {formatBytes(doc.file_size_bytes)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => void openViewDoc(doc)}
                          aria-label={`Visualizar documento ${doc.title}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openEditDoc(doc)}
                          aria-label={`Editar documento ${doc.title}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(doc)}
                          aria-label={`Excluir documento ${doc.title}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="space-y-6">
          {/* Arquitetura de importadores suportados */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Adaptadores de importação previstos
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Cada formato possui um módulo independente no servidor. Arquivos originais nunca são excluídos durante o processo.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {importers.map((imp) => (
                <div
                  key={imp.kind}
                  className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {imp.label}
                    </span>
                    <span className="font-mono text-xs text-slate-500">
                      {imp.acceptedExtensions.join(', ')}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {imp.notes}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {sources.length === 0 ? (
            <EmptyState
              title="Nenhuma importação registrada ainda"
              description="Inicie registrando um lote de exportação ou documento com verificação de integridade SHA-256."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Fonte</th>
                    <th className="px-4 py-3">Formato</th>
                    <th className="px-4 py-3">Etapa de integridade</th>
                    <th className="px-4 py-3">SHA-256</th>
                    <th className="px-4 py-3 text-right">Registrado em</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {sources.map((src) => {
                    const stage: FilePipelineStage =
                      src.pipeline_stage ??
                      (src.import_status === 'processed'
                        ? 'extracted_indexed'
                        : src.storage_object_key
                          ? 'gcs_stored'
                          : src.import_status === 'storage_failed'
                            ? 'storage_failed'
                            : 'db_registered');

                    return (
                      <tr key={src.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3.5">
                          <p className="font-medium text-slate-900 dark:text-slate-100">{src.title}</p>
                          {src.original_filename && (
                            <p className="font-mono text-xs text-slate-500">{src.original_filename}</p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300">
                          {SOURCE_KIND_LABELS[src.source_kind] ?? src.source_kind}
                        </td>
                        <td className="px-4 py-3.5 text-xs">
                          <p
                            className={`font-medium ${
                              stage === 'storage_failed'
                                ? 'text-rose-700 dark:text-rose-400'
                                : stage === 'gcs_stored' || stage === 'extracted_indexed'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {PIPELINE_STAGE_LABELS[stage]}
                          </p>
                          {src.storage_error && (
                            <p className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-400">
                              {src.storage_error}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-500">
                          {shortHash(src.sha256_hash)}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-500">
                          {formatDateTimeBR(src.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Modal Importar Arquivo / Fonte */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Registrar e validar importação"
        description={
          systemStatus?.database.provider === 'firestore'
            ? 'Cloud Firestore ativo: arquivos enviados têm integridade SHA-256 validada, duplicidade verificada e conteúdo textual preservado com segurança no seu arquivo privado.'
            : systemStatus?.storage.configured
            ? `Bucket GCS configurado. Limite de upload: ${systemStatus.storage.maxUploadSizeMb} MB. A importação só será concluída após preservação no GCS.`
            : 'Google Cloud Storage não configurado: você pode cadastrar metadados sem arquivo, mas envios com arquivo físico serão bloqueados até o GCS estar ativo.'
        }
      >
        <form onSubmit={handleImportSubmit} className="space-y-4">
          {uploadError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
              {uploadError}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Tipo de fonte / importador *
            </label>
            <select
              value={sourceKind}
              onChange={(e) => setSourceKind(e.target.value as SourceKind)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              {importers.map((imp) => (
                <option key={imp.kind} value={imp.kind}>
                  {imp.label} ({imp.acceptedExtensions.join(', ')})
                </option>
              ))}
            </select>
            {selectedImporter && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {selectedImporter.notes}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Título do registro *
            </label>
            <input
              type="text"
              required
              value={importTitle}
              onChange={(e) => setImportTitle(e.target.value)}
              placeholder="Ex.: Exportação ChatGPT - Novembro 2026"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Categoria
              </label>
              <select
                value={importCatId}
                onChange={(e) => setImportCatId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Sem categoria</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} — ${c.name}` : c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Projeto
              </label>
              <select
                value={importProjId}
                onChange={(e) => setImportProjId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Nenhum projeto</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Arquivo original (opcional para cadastro prévio de fonte)
            </label>
            <input
              type="file"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-200 dark:text-slate-300 dark:file:bg-slate-800 dark:file:text-slate-200"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Observações
            </label>
            <textarea
              rows={2}
              value={importDesc}
              onChange={(e) => setImportDesc(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {uploading ? 'Validando...' : 'Registrar importação'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Novo / Editar Documento */}
      <Modal
        open={docModalOpen}
        onClose={() => {
          setDocModalOpen(false);
          setEditingDoc(null);
        }}
        title={editingDoc ? 'Editar documento' : 'Cadastrar documento textual'}
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleCreateOrEditDoc} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Título *
              </label>
              <input
                type="text"
                required
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Data do documento
              </label>
              <input
                type="date"
                value={docDate}
                onChange={(e) => setDocDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Tipo
              </label>
              <input
                type="text"
                value={docType}
                onChange={(e) => setDocType(e.target.value)}
                placeholder="manual, nota, ata..."
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Categoria
              </label>
              <select
                value={docCatId}
                onChange={(e) => setDocCatId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Sem categoria</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} — ${c.name}` : c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Projeto
              </label>
              <select
                value={docProjId}
                onChange={(e) => setDocProjId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Nenhum projeto</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Descrição
            </label>
            <input
              type="text"
              value={docDesc}
              onChange={(e) => setDocDesc(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Conteúdo original
            </label>
            <textarea
              rows={5}
              value={docContent}
              onChange={(e) => setDocContent(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Resumo do proprietário
            </label>
            <textarea
              rows={2}
              value={docSummary}
              onChange={(e) => setDocSummary(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setDocModalOpen(false);
                setEditingDoc(null);
              }}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingDoc}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {savingDoc ? 'Salvando...' : editingDoc ? 'Salvar alterações' : 'Salvar documento'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Visualizar Documento */}
      <Modal
        open={Boolean(viewingDoc)}
        onClose={() => setViewingDoc(null)}
        title={viewingDoc?.title ?? 'Documento'}
        maxWidthClass="max-w-3xl"
      >
        {viewingDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-2">
                <span>{ORIGIN_LABELS[viewingDoc.origin_type]}</span>
                <span aria-hidden="true">·</span>
                <span>{VALIDATION_LABELS[viewingDoc.validation_status]}</span>
                {viewingDoc.category_name && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{viewingDoc.category_name}</span>
                  </>
                )}
                {viewingDoc.project_title && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Projeto: {viewingDoc.project_title}</span>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {viewingDoc.storage_object_key && (
                  <button
                    type="button"
                    onClick={() =>
                      void downloadPrivateBackupObject(
                        viewingDoc.storage_object_key!,
                        viewingDoc.original_filename || viewingDoc.title
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Baixar original</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openEditDoc(viewingDoc)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Editar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(viewingDoc)}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Excluir</span>
                </button>
              </div>
            </div>

            <dl className="grid gap-3 rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-900/60 sm:grid-cols-3">
              <div>
                <dt className="text-slate-500">Data</dt>
                <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200">
                  {viewingDoc.document_date ? formatDateBR(viewingDoc.document_date) : formatDateTimeBR(viewingDoc.created_at)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Tamanho</dt>
                <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200">
                  {formatBytes(viewingDoc.file_size_bytes)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">SHA-256</dt>
                <dd className="mt-0.5 font-mono text-slate-800 dark:text-slate-200 break-all">
                  {viewingDoc.sha256_hash ?? 'Não calculado'}
                </dd>
              </div>
            </dl>

            {viewingDoc.limitation_note && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                {viewingDoc.limitation_note}
              </div>
            )}

            {viewingDoc.description && (
              <div>
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Descrição</p>
                <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{viewingDoc.description}</p>
              </div>
            )}

            {viewingDoc.summary && (
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/40">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Resumo</p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                  {viewingDoc.summary}
                </p>
              </div>
            )}

            <div>
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Conteúdo original preservado
                {viewingDoc.is_chunked ? ` (${viewingDoc.chunk_count ?? 1} blocos integrais)` : ''}
              </p>
              {loadingDocDetail ? (
                <LoadingState label="Carregando conteúdo integral do documento..." />
              ) : viewingDoc.original_content ? (
                <pre className="mt-1 max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-4 font-sans text-sm leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {viewingDoc.original_content}
                </pre>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  Nenhum texto extraído disponível para este registro.
                </p>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDeleteDoc()}
        title="Excluir documento"
        message={`Deseja excluir permanentemente o documento "${deleteTarget?.title}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        destructive
        loading={deletingDoc}
      />
    </div>
  );
}
