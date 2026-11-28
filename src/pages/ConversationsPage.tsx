import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MessageSquarePlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import type {
  Category,
  Conversation,
  ConversationMessage,
  Project,
  ValidationStatus,
} from '../types/archive';
import {
  formatDateTimeBR,
  ORIGIN_LABELS,
  PRIVACY_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

export function ConversationsPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [detailConv, setDetailConv] = useState<Conversation | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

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

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [convRes, catRes, projRes] = await Promise.all([
        apiRequest<{ items: Conversation[] }>('/api/conversations'),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
      ]);
      setConversations(convRes.items);
      setCategories(catRes.items.filter((c) => !c.is_archived));
      setProjects(projRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar conversas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openDetail = async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await apiRequest<{ item: Conversation }>(`/api/conversations/${id}`);
      setDetailConv(res.item);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir conversa.');
    } finally {
      setDetailLoading(false);
    }
  };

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

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Conversas de Inteligência Artificial
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Históricos preservados com ordem original, papel dos participantes e situação de validação.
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
        <EmptyState
          title="Nenhuma conversa registrada"
          description="Registre conversas manualmente ou importe arquivos de exportação na seção Documentos para preservar diálogos completos com IAs."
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
      ) : (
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
                <span className="font-mono tabular-nums">{formatDateTimeBR(conv.created_at)}</span>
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
        maxWidthClass="max-w-3xl"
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

            {detailConv.summary && (
              <div className="rounded-lg bg-slate-50 p-4 text-sm text-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Resumo contextual
                </p>
                <p className="mt-1 whitespace-pre-wrap">{detailConv.summary}</p>
              </div>
            )}

            <div className="space-y-3">
              {detailConv.messages?.map((m) => (
                <div
                  key={m.id ?? m.sequence_order}
                  className={`rounded-lg border p-4 ${
                    m.role === 'user'
                      ? 'border-blue-200/80 bg-blue-50/40 dark:border-blue-900/50 dark:bg-blue-950/20'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/60'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {m.role === 'user'
                        ? 'Proprietário'
                        : m.role === 'assistant'
                        ? 'Resposta da IA (não confirmada automaticamente)'
                        : 'Sistema'}
                    </span>
                    <span className="font-mono tabular-nums">#{m.sequence_order}</span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                    {m.content}
                  </p>
                </div>
              ))}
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
