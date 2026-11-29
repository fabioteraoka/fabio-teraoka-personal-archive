import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  GitBranch,
  ListOrdered,
  MessageSquarePlus,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest, downloadPrivateBackupObject } from '../services/apiClient';
import type {
  BackupAttachmentRef,
  Category,
  Conversation,
  ConversationMessage,
  Project,
  ValidationStatus,
} from '../types/archive';
import {
  formatBytes,
  formatDateTimeBR,
  ORIGIN_LABELS,
  PRIVACY_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

interface PaginatedConversationsResponse {
  items: Conversation[];
  page?: number;
  pageSize?: number;
  total?: number;
  totalPages?: number;
  hasNextPage?: boolean;
}

interface TreeRenderNode {
  message: ConversationMessage;
  depth: number;
  hasParentLink: boolean;
}

const TREE_INDENT_CLASSES = [
  'ml-0',
  'ml-4',
  'ml-8',
  'ml-12',
  'ml-16',
  'ml-20',
  'ml-24',
] as const;

function buildMessageTreeNodes(messages: ConversationMessage[]): TreeRenderNode[] {
  if (messages.length === 0) return [];

  const sorted = [...messages].sort((a, b) => a.sequence_order - b.sequence_order);
  const byKey = new Map<string, ConversationMessage>();
  const keyOf = (m: ConversationMessage, idx: number): string =>
    m.external_message_id || m.id || `seq_${m.sequence_order}_${idx}`;

  sorted.forEach((m, idx) => {
    const primary = keyOf(m, idx);
    byKey.set(primary, m);
    if (m.id && m.id !== primary) byKey.set(m.id, m);
    if (m.external_message_id && m.external_message_id !== primary) {
      byKey.set(m.external_message_id, m);
    }
  });

  const childrenMap = new Map<ConversationMessage, ConversationMessage[]>();
  const roots: ConversationMessage[] = [];

  for (const m of sorted) {
    const parent = m.parent_message_id ? byKey.get(m.parent_message_id) : undefined;
    if (parent && parent !== m) {
      const list = childrenMap.get(parent) ?? [];
      list.push(m);
      childrenMap.set(parent, list);
    } else {
      roots.push(m);
    }
  }

  // Garante vínculos declarados em children_ids caso parent_message_id esteja ausente
  for (const parent of sorted) {
    for (const childId of parent.children_ids ?? []) {
      const child = byKey.get(childId);
      if (child && child !== parent && !child.parent_message_id) {
        const list = childrenMap.get(parent) ?? [];
        if (!list.includes(child)) {
          list.push(child);
          childrenMap.set(parent, list);
          const rootIdx = roots.indexOf(child);
          if (rootIdx >= 0) roots.splice(rootIdx, 1);
        }
      }
    }
  }

  const sortSiblings = (a: ConversationMessage, b: ConversationMessage): number => {
    const sibA = a.sibling_index ?? 0;
    const sibB = b.sibling_index ?? 0;
    if (sibA !== sibB) return sibA - sibB;
    return a.sequence_order - b.sequence_order;
  };

  const result: TreeRenderNode[] = [];
  const visited = new Set<ConversationMessage>();

  const walk = (node: ConversationMessage, depth: number, hasParentLink: boolean) => {
    if (visited.has(node)) return;
    visited.add(node);
    result.push({ message: node, depth, hasParentLink });

    const children = [...(childrenMap.get(node) ?? [])].sort(sortSiblings);
    for (const child of children) {
      walk(child, depth + 1, true);
    }
  };

  roots.sort(sortSiblings);
  for (const root of roots) {
    walk(root, 0, false);
  }

  // Fallback de segurança para ciclos ou nós isolados
  for (const m of sorted) {
    if (!visited.has(m)) {
      walk(m, 0, false);
    }
  }

  return result;
}

function getRoleDisplayLabel(msg: ConversationMessage): string {
  if (msg.role === 'user') return 'Proprietário';
  if (msg.role === 'assistant') return 'Resposta da IA (não confirmada automaticamente)';
  if (msg.role === 'tool') return 'Ferramenta / Execução';
  return 'Sistema';
}

export function ConversationsPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & pagination
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [detailConv, setDetailConv] = useState<Conversation | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailViewMode, setDetailViewMode] = useState<'chronological' | 'tree'>('chronological');
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Form state
  const [title, setTitle] = useState('');
  const [aiProvider, setAiProvider] = useState('chatgpt');
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [summary, setSummary] = useState('');
  const [messages, setMessages] = useState<ConversationMessage[]>([
    { sequence_order: 1, role: 'user', content: '' },
    { sequence_order: 2, role: 'assistant', content: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Edit & delete state
  const [editingConv, setEditingConv] = useState<Conversation | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editProvider, setEditProvider] = useState('chatgpt');
  const [editCategoryId, setEditCategoryId] = useState('');
  const [editProjectId, setEditProjectId] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editValidation, setEditValidation] = useState<ValidationStatus>('pending');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState(false);

  const hasActiveFilters = Boolean(appliedQuery || providerFilter || dateFrom || dateTo);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', '25');
      if (appliedQuery) params.set('q', appliedQuery);
      if (providerFilter) params.set('aiProvider', providerFilter);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);

      const [convRes, catRes, projRes] = await Promise.all([
        apiRequest<PaginatedConversationsResponse>(`/api/conversations?${params.toString()}`),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
      ]);
      setConversations(convRes.items);
      setTotal(convRes.total ?? convRes.items.length);
      setTotalPages(convRes.totalPages ?? 1);
      setHasNextPage(Boolean(convRes.hasNextPage));
      setCategories(catRes.items.filter((c) => !c.is_archived));
      setProjects(projRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar conversas.');
    } finally {
      setLoading(false);
    }
  }, [page, appliedQuery, providerFilter, dateFrom, dateTo]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleApplySearch = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedQuery(queryInput.trim());
  };

  const clearAllFilters = () => {
    setQueryInput('');
    setAppliedQuery('');
    setProviderFilter('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    setDownloadError(null);
    try {
      const res = await apiRequest<{ item: Conversation }>(`/api/conversations/${id}`);
      const item = res.item;
      const hasTree = (item.messages ?? []).some(
        (m) => Boolean(m.parent_message_id) || m.is_active_branch === false || (m.sibling_index ?? 0) > 0
      );
      setDetailViewMode(hasTree ? 'tree' : 'chronological');
      setDetailConv(item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir conversa.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDownloadAttachment = async (att: BackupAttachmentRef) => {
    if (!att.storage_object_key) return;
    setDownloadError(null);
    setDownloadingKey(att.storage_object_key);
    try {
      await downloadPrivateBackupObject(att.storage_object_key, att.filename);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : 'Não foi possível baixar o anexo privado.'
      );
    } finally {
      setDownloadingKey(null);
    }
  };

  const detailTreeNodes = useMemo(
    () => buildMessageTreeNodes(detailConv?.messages ?? []),
    [detailConv?.messages]
  );

  const hasAlternativeBranches = useMemo(
    () =>
      (detailConv?.messages ?? []).some(
        (m) => m.is_active_branch === false || (m.sibling_index ?? 0) > 0
      ),
    [detailConv?.messages]
  );

  const addMessageRow = () => {
    setMessages((prev) => [
      ...prev,
      {
        sequence_order: prev.length + 1,
        role: prev[prev.length - 1]?.role === 'user' ? 'assistant' : 'user',
        content: '',
      },
    ]);
  };

  const removeMessageRow = (index: number) => {
    if (messages.length <= 1) return;
    setMessages((prev) =>
      prev
        .filter((_, idx) => idx !== index)
        .map((m, idx) => ({ ...m, sequence_order: idx + 1 }))
    );
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const validMessages = messages.filter((m) => m.content.trim().length > 0);
    if (title.trim().length < 2) {
      setFormError('Informe um título com pelo menos 2 caracteres.');
      return;
    }
    if (validMessages.length === 0) {
      setFormError('Adicione pelo menos uma mensagem com conteúdo.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          ai_provider: aiProvider,
          category_id: categoryId || null,
          project_id: projectId || null,
          summary: summary.trim() || null,
          origin_type: 'reported_in_conversation',
          validation_status: 'pending',
          privacy_level: 'private',
          messages: validMessages.map((m, idx) => ({
            sequence_order: idx + 1,
            role: m.role,
            content: m.content.trim(),
          })),
        }),
      });
      setCreateOpen(false);
      setTitle('');
      setSummary('');
      setMessages([
        { sequence_order: 1, role: 'user', content: '' },
        { sequence_order: 2, role: 'assistant', content: '' },
      ]);
      setFeedback('Conversa registrada com preservação da ordem das mensagens.');
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao salvar conversa.');
    } finally {
      setSaving(false);
    }
  };

  const handleValidationChange = async (convId: string, status: ValidationStatus) => {
    try {
      await apiRequest(`/api/conversations/${convId}`, {
        method: 'PATCH',
        body: JSON.stringify({ validation_status: status }),
      });
      setDetailConv((prev) => (prev ? { ...prev, validation_status: status } : null));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar validação.');
    }
  };

  const openEdit = (conv: Conversation) => {
    setEditingConv(conv);
    setEditTitle(conv.title);
    setEditProvider(conv.ai_provider);
    setEditCategoryId(conv.category_id ?? '');
    setEditProjectId(conv.project_id ?? '');
    setEditSummary(conv.summary ?? '');
    setEditValidation(conv.validation_status);
  };

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingConv || editTitle.trim().length < 2) return;
    setSavingEdit(true);
    try {
      await apiRequest(`/api/conversations/${editingConv.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: editTitle.trim(),
          ai_provider: editProvider,
          category_id: editCategoryId || null,
          project_id: editProjectId || null,
          summary: editSummary.trim() || null,
          validation_status: editValidation,
        }),
      });
      if (detailConv?.id === editingConv.id) {
        setDetailConv(null);
      }
      setEditingConv(null);
      setFeedback('Conversa atualizada.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar conversa.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/conversations/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      if (detailConv?.id === deleteTarget.id) {
        setDetailConv(null);
      }
      setFeedback(`Conversa "${deleteTarget.title}" excluída.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir conversa.');
    } finally {
      setDeleting(false);
    }
  };

  const renderMessageCard = (
    m: ConversationMessage,
    opts?: { depth?: number; treeMode?: boolean }
  ) => {
    const depth = opts?.depth ?? 0;
    const indentClass = opts?.treeMode
      ? TREE_INDENT_CLASSES[Math.min(depth, TREE_INDENT_CLASSES.length - 1)]
      : '';
    const isAltBranch = m.is_active_branch === false;

    return (
      <div
        key={m.id ?? m.external_message_id ?? m.sequence_order}
        className={`${indentClass} rounded-lg border p-4 ${
          m.role === 'user'
            ? 'border-blue-200/80 bg-blue-50/40 dark:border-blue-900/50 dark:bg-blue-950/20'
            : isAltBranch
            ? 'border-amber-200/90 bg-amber-50/30 dark:border-amber-900/50 dark:bg-amber-950/15'
            : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-slate-700 dark:text-slate-200">
              {getRoleDisplayLabel(m)}
            </span>
            {m.raw_sender && m.raw_sender !== m.role && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[11px]">{m.raw_sender}</span>
              </>
            )}
            {m.model_name && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[11px]">{m.model_name}</span>
              </>
            )}
            {isAltBranch && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-amber-700 dark:text-amber-300">
                  Ramo alternativo (irmão #{(m.sibling_index ?? 0) + 1})
                </span>
              </>
            )}
            {!isAltBranch && (m.sibling_index ?? 0) > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>Ramo #{(m.sibling_index ?? 0) + 1}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
            {m.message_timestamp && (
              <>
                <span>{formatDateTimeBR(m.message_timestamp)}</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>#{m.sequence_order}</span>
          </div>
        </div>

        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-200">
          {m.content}
        </p>

        {m.attachments && m.attachments.length > 0 && (
          <div className="mt-3 space-y-1.5 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
            {m.attachments.map((att) => (
              <div
                key={`${att.external_id}_${att.zip_entry_path ?? att.filename}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate font-medium">{att.filename}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[11px] text-slate-400">{att.mime_type}</span>
                  {att.size_bytes !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400">
                        {formatBytes(att.size_bytes)}
                      </span>
                    </>
                  )}
                </div>
                {att.storage_object_key ? (
                  <button
                    type="button"
                    disabled={downloadingKey === att.storage_object_key}
                    onClick={() => void handleDownloadAttachment(att)}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3 w-3" />
                    <span>
                      {downloadingKey === att.storage_object_key ? 'Baixando...' : 'Baixar'}
                    </span>
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400">
                    Metadado preservado (binário ausente no ZIP)
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Conversas de Inteligência Artificial
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Históricos preservados com ordem original, árvore de ramos, origem e situação de validação.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span>Registrar conversa</span>
        </button>
      </div>

      {/* Filtros de busca, plataforma e período */}
      <form
        onSubmit={handleApplySearch}
        className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-12 dark:border-slate-800 dark:bg-[#0F1623]"
      >
        <div className="sm:col-span-5">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Buscar título ou resumo
          </label>
          <div className="relative mt-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Palavra-chave..."
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Plataforma
          </label>
          <select
            value={providerFilter}
            onChange={(e) => {
              setProviderFilter(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="">Todas</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="gemini">Gemini</option>
            <option value="grok">Grok</option>
            <option value="claude">Claude</option>
            <option value="other">Outro</option>
          </select>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Data inicial
          </label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Data final
          </label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="flex items-end gap-1.5 sm:col-span-1">
          <button
            type="submit"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Filtrar
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearAllFilters}
              aria-label="Limpar filtros"
              title="Limpar filtros"
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void loadData()} />
      ) : conversations.length === 0 ? (
        hasActiveFilters ? (
          <EmptyState
            title="Nenhuma conversa encontrada"
            description="Nenhuma conversa corresponde aos filtros informados."
            action={
              <button
                type="button"
                onClick={clearAllFilters}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Limpar filtros
              </button>
            }
          />
        ) : (
          <EmptyState
            title="Nenhuma conversa registrada"
            description="Registre conversas manualmente ou use Importar backups de IAs para preservar diálogos completos com ramificações e anexos."
            action={
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Registrar primeira conversa
              </button>
            }
          />
        )
      ) : (
        <div className="space-y-4">
          <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623]">
            {conversations.map((conv) => (
              <div
                key={conv.id}
                className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between dark:hover:bg-slate-800/40"
              >
                <button
                  type="button"
                  onClick={() => void openDetail(conv.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                    {conv.title}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="uppercase">{conv.ai_provider}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{conv.message_count ?? 0} mensagens</span>
                    {conv.model_name && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px]">{conv.model_name}</span>
                      </>
                    )}
                    {conv.zip_filename && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[180px]" title={conv.zip_filename}>
                          ZIP: {conv.zip_filename}
                        </span>
                      </>
                    )}
                    {conv.category_name && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{conv.category_name}</span>
                      </>
                    )}
                    {conv.project_title && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Projeto: {conv.project_title}</span>
                      </>
                    )}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                  <span>{VALIDATION_LABELS[conv.validation_status]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatDateTimeBR(conv.conversation_started_at ?? conv.created_at)}
                  </span>
                  <div className="flex items-center gap-1 pl-1">
                    <button
                      type="button"
                      onClick={() => openEdit(conv)}
                      aria-label={`Editar conversa ${conv.title}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(conv)}
                      aria-label={`Excluir conversa ${conv.title}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
            <span className="tabular-nums">
              {total} {total === 1 ? 'conversa encontrada' : 'conversas encontradas'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Anterior</span>
              </button>
              <span className="font-mono tabular-nums">
                Página {page} de {totalPages}
              </span>
              <button
                type="button"
                disabled={!hasNextPage}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span>Próxima</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de criação */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Registrar conversa de IA"
        description="As respostas de IA são classificadas como pendentes de validação até confirmação explícita do proprietário."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          {formError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
              {formError}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Título da conversa *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Análise de arquitetura de estoque"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Provedor de IA
              </label>
              <select
                value={aiProvider}
                onChange={(e) => setAiProvider(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="chatgpt">ChatGPT (OpenAI)</option>
                <option value="gemini">Gemini (Google)</option>
                <option value="grok">Grok (xAI)</option>
                <option value="claude">Claude (Anthropic)</option>
                <option value="other">Outro</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Categoria
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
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

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Projeto vinculado (opcional)
              </label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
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

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Resumo contextual (opcional)
              </label>
              <textarea
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Breve resumo do objetivo da conversa"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Mensagens em ordem cronológica
              </span>
              <button
                type="button"
                onClick={addMessageRow}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Adicionar mensagem</span>
              </button>
            </div>

            {messages.map((msg, idx) => (
              <div
                key={idx}
                className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-slate-500">#{idx + 1}</span>
                    <select
                      value={msg.role}
                      onChange={(e) => {
                        const role = e.target.value as ConversationMessage['role'];
                        setMessages((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, role } : item))
                        );
                      }}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="user">Proprietário (user)</option>
                      <option value="assistant">Inteligência Artificial (assistant)</option>
                      <option value="system">Sistema (system)</option>
                    </select>
                  </div>
                  {messages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeMessageRow(idx)}
                      aria-label="Remover mensagem"
                      className="text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={msg.content}
                  onChange={(e) => {
                    const content = e.target.value;
                    setMessages((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, content } : item))
                    );
                  }}
                  placeholder="Conteúdo original da mensagem..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Salvando...' : 'Salvar conversa'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal de detalhe */}
      <Modal
        open={Boolean(detailConv) || detailLoading}
        onClose={() => setDetailConv(null)}
        title={detailConv?.title ?? 'Carregando conversa...'}
        maxWidthClass="max-w-4xl"
      >
        {detailLoading ? (
          <LoadingState label="Carregando histórico completo..." />
        ) : detailConv ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-2">
                <span className="uppercase font-medium text-slate-700 dark:text-slate-300">
                  {detailConv.ai_provider}
                </span>
                <span aria-hidden="true">·</span>
                <span>{ORIGIN_LABELS[detailConv.origin_type]}</span>
                <span aria-hidden="true">·</span>
                <span>{PRIVACY_LABELS[detailConv.privacy_level]}</span>
                {detailConv.model_name && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{detailConv.model_name}</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                <label className="text-xs font-medium">Validação:</label>
                <select
                  value={detailConv.validation_status}
                  onChange={(e) =>
                    void handleValidationChange(detailConv.id, e.target.value as ValidationStatus)
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="pending">Pendente de validação</option>
                  <option value="needs_review">Em revisão</option>
                  <option value="validated">Validado pelo proprietário</option>
                  <option value="rejected">Descartado</option>
                </select>
              </div>
            </div>

            {(detailConv.zip_filename ||
              detailConv.zip_sha256 ||
              detailConv.source_file ||
              detailConv.current_node_id ||
              (detailConv.attachments && detailConv.attachments.length > 0)) && (
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/50">
                <div className="grid gap-2 sm:grid-cols-2">
                  {detailConv.zip_filename && (
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Pacote ZIP: </span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {detailConv.zip_filename}
                      </span>
                    </div>
                  )}
                  {detailConv.source_file && (
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Arquivo no ZIP: </span>
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {detailConv.source_file}
                      </span>
                    </div>
                  )}
                  {detailConv.zip_sha256 && (
                    <div className="truncate">
                      <span className="text-slate-500 dark:text-slate-400">SHA-256 do ZIP: </span>
                      <span
                        className="font-mono text-slate-800 dark:text-slate-200"
                        title={detailConv.zip_sha256}
                      >
                        {detailConv.zip_sha256.slice(0, 16)}…{detailConv.zip_sha256.slice(-8)}
                      </span>
                    </div>
                  )}
                  {detailConv.current_node_id && (
                    <div className="truncate">
                      <span className="text-slate-500 dark:text-slate-400">Nó ativo: </span>
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {detailConv.current_node_id}
                      </span>
                    </div>
                  )}
                </div>

                {detailConv.attachments && detailConv.attachments.length > 0 && (
                  <div className="mt-3 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                    <p className="mb-1.5 font-medium text-slate-600 dark:text-slate-300">
                      Anexos vinculados à conversa
                    </p>
                    <div className="space-y-1.5">
                      {detailConv.attachments.map((att) => (
                        <div
                          key={`${att.external_id}_${att.zip_entry_path ?? att.filename}`}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex min-w-0 items-center gap-1.5 text-slate-700 dark:text-slate-200">
                            <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">{att.filename}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {att.mime_type}
                            </span>
                          </div>
                          {att.storage_object_key ? (
                            <button
                              type="button"
                              disabled={downloadingKey === att.storage_object_key}
                              onClick={() => void handleDownloadAttachment(att)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Download className="h-3 w-3" />
                              <span>
                                {downloadingKey === att.storage_object_key
                                  ? 'Baixando...'
                                  : 'Baixar'}
                              </span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              Referência sem binário no GCS
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {downloadError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                {downloadError}
              </div>
            )}

            {detailConv.summary && (
              <div className="rounded-lg bg-slate-50 p-4 text-sm text-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Resumo contextual
                </p>
                <p className="mt-1 whitespace-pre-wrap">{detailConv.summary}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                {(detailConv.messages ?? []).length} mensagens carregadas
                {hasAlternativeBranches ? ' · Contém ramificações alternativas' : ''}
              </span>

              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setDetailViewMode('chronological')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    detailViewMode === 'chronological'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <ListOrdered className="h-3.5 w-3.5" />
                  <span>Ordem cronológica</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailViewMode('tree')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    detailViewMode === 'tree'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>Árvore de ramos</span>
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {detailViewMode === 'tree'
                ? detailTreeNodes.map((node) =>
                    renderMessageCard(node.message, { depth: node.depth, treeMode: true })
                  )
                : detailConv.messages?.map((m) => renderMessageCard(m))}
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Modal de edição */}
      <Modal
        open={Boolean(editingConv)}
        onClose={() => setEditingConv(null)}
        title="Editar metadados da conversa"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Título *
            </label>
            <input
              type="text"
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Provedor de IA
              </label>
              <select
                value={editProvider}
                onChange={(e) => setEditProvider(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="chatgpt">ChatGPT (OpenAI)</option>
                <option value="gemini">Gemini (Google)</option>
                <option value="grok">Grok (xAI)</option>
                <option value="claude">Claude (Anthropic)</option>
                <option value="other">Outro</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Validação
              </label>
              <select
                value={editValidation}
                onChange={(e) => setEditValidation(e.target.value as ValidationStatus)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="pending">Pendente de validação</option>
                <option value="needs_review">Em revisão</option>
                <option value="validated">Validado pelo proprietário</option>
                <option value="rejected">Descartado</option>
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Categoria
              </label>
              <select
                value={editCategoryId}
                onChange={(e) => setEditCategoryId(e.target.value)}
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
                Projeto vinculado
              </label>
              <select
                value={editProjectId}
                onChange={(e) => setEditProjectId(e.target.value)}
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
              Resumo contextual
            </label>
            <textarea
              rows={3}
              value={editSummary}
              onChange={(e) => setEditSummary(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setEditingConv(null)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {savingEdit ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Excluir conversa"
        message={`Deseja excluir permanentemente a conversa "${deleteTarget?.title}" e todas as suas mensagens? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        destructive
        loading={deleting}
      />
    </div>
  );
}

