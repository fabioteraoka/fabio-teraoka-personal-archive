import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import type {
  Category,
  KnowledgeNote,
  OriginType,
  Project,
  SourceRecord,
  ValidationStatus,
} from '../types/archive';
import {
  formatDateBR,
  ORIGIN_LABELS,
  VALIDATION_LABELS,
} from '../utilities/formatters';

export function KnowledgePage() {
  const [notes, setNotes] = useState<KnowledgeNote[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<KnowledgeNote | null>(null);

  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [summary, setSummary] = useState('');
  const [interpretation, setInterpretation] = useState('');
  const [confirmedFact, setConfirmedFact] = useState('');
  const [originType, setOriginType] = useState<OriginType>('pending_validation');
  const [validationStatus, setValidationStatus] = useState<ValidationStatus>('pending');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeNote | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [kRes, cRes, pRes, sRes] = await Promise.all([
        apiRequest<{ items: KnowledgeNote[] }>('/api/knowledge'),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
        apiRequest<{ items: SourceRecord[] }>('/api/sources'),
      ]);
      setNotes(kRes.items);
      setCategories(cRes.items.filter((c) => !c.is_archived));
      setProjects(pRes.items);
      setSources(sRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar notas de conhecimento.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreate = () => {
    setEditing(null);
    setTitle('');
    setCategoryId('');
    setProjectId('');
    setSourceId('');
    setOriginalContent('');
    setSummary('');
    setInterpretation('');
    setConfirmedFact('');
    setOriginType('pending_validation');
    setValidationStatus('pending');
    setModalOpen(true);
  };

  const openEdit = (n: KnowledgeNote) => {
    setEditing(n);
    setTitle(n.title);
    setCategoryId(n.category_id ?? '');
    setProjectId(n.project_id ?? '');
    setSourceId(n.source_id ?? '');
    setOriginalContent(n.original_content ?? '');
    setSummary(n.summary ?? '');
    setInterpretation(n.interpretation ?? '');
    setConfirmedFact(n.confirmed_fact ?? '');
    setOriginType(n.origin_type);
    setValidationStatus(n.validation_status);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) return;
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        category_id: categoryId || null,
        project_id: projectId || null,
        source_id: sourceId || null,
        original_content: originalContent.trim() || null,
        summary: summary.trim() || null,
        interpretation: interpretation.trim() || null,
        confirmed_fact: confirmedFact.trim() || null,
        origin_type: originType,
        validation_status: validationStatus,
        privacy_level: 'private',
      };
      if (editing) {
        await apiRequest(`/api/knowledge/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback('Registro de conhecimento atualizado.');
      } else {
        await apiRequest('/api/knowledge', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback('Conhecimento registrado com rastreabilidade de origem.');
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar conhecimento.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/knowledge/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setFeedback(`Conhecimento "${deleteTarget.title}" excluído.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir conhecimento.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Base de Conhecimentos
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Separação rigorosa entre conteúdo original, resumo, interpretação e informação confirmada pelo proprietário.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Registrar conhecimento</span>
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
      ) : notes.length === 0 ? (
        <EmptyState
          title="Nenhum registro de conhecimento"
          description="Consolide aprendizados e fatos verificados separando claramente o que veio de documentos ou IAs do que foi confirmado por você."
          action={
            <button
              type="button"
              onClick={openCreate}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Criar primeiro registro
            </button>
          }
        />
      ) : (
        <div className="space-y-4">
          {notes.map((note) => (
            <article
              key={note.id}
              className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>{ORIGIN_LABELS[note.origin_type]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{VALIDATION_LABELS[note.validation_status]}</span>
                    {note.category_name && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{note.category_name}</span>
                      </>
                    )}
                    {note.source_title && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Fonte: {note.source_title}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatDateBR(note.updated_at)}</span>
                  </div>
                  <h3 className="mt-2 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    {note.title}
                  </h3>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(note)}
                    aria-label="Editar conhecimento"
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(note)}
                    aria-label="Excluir conhecimento"
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 md:grid-cols-2 dark:border-slate-800/80">
                {note.confirmed_fact && (
                  <div>
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      Informação confirmada
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                      {note.confirmed_fact}
                    </p>
                  </div>
                )}
                {note.summary && (
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Resumo
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                      {note.summary}
                    </p>
                  </div>
                )}
                {note.interpretation && (
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Interpretação
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                      {note.interpretation}
                    </p>
                  </div>
                )}
                {note.original_content && (
                  <div>
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Conteúdo original
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-400">
                      {note.original_content}
                    </p>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar conhecimento' : 'Novo registro de conhecimento'}
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Título *
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Classificação de origem
              </label>
              <select
                value={originType}
                onChange={(e) => setOriginType(e.target.value as OriginType)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="owner_confirmed">Confirmado pelo proprietário</option>
                <option value="extracted_from_document">Extraído de documento</option>
                <option value="reported_in_conversation">Relatado em conversa</option>
                <option value="ai_generated">Produzido por IA</option>
                <option value="pending_validation">Pendente de validação</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Situação de validação
              </label>
              <select
                value={validationStatus}
                onChange={(e) => setValidationStatus(e.target.value as ValidationStatus)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="pending">Pendente de validação</option>
                <option value="needs_review">Em revisão</option>
                <option value="validated">Validado</option>
                <option value="rejected">Descartado</option>
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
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
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Projeto
              </label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Nenhum</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Fonte de origem
              </label>
              <select
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Sem fonte externa</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Conteúdo original (trecho literal)
              </label>
              <textarea
                rows={3}
                value={originalContent}
                onChange={(e) => setOriginalContent(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Resumo
              </label>
              <textarea
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Interpretação / análise
              </label>
              <textarea
                rows={3}
                value={interpretation}
                onChange={(e) => setInterpretation(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Informação confirmada (fato validado)
              </label>
              <textarea
                rows={3}
                value={confirmedFact}
                onChange={(e) => setConfirmedFact(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Salvando...' : 'Salvar conhecimento'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Excluir registro de conhecimento"
        message={`Deseja excluir permanentemente o conhecimento "${deleteTarget?.title}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        destructive
        loading={deleting}
      />
    </div>
  );
}
