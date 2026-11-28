import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { GitCommitHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import type { Category, DecisionRecord, Project } from '../types/archive';
import { formatDateBR, ORIGIN_LABELS } from '../utilities/formatters';

export function DecisionsPage() {
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecisionRecord | null>(null);
  const [title, setTitle] = useState('');
  const [context, setContext] = useState('');
  const [decisionMade, setDecisionMade] = useState('');
  const [rationale, setRationale] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [decidedAt, setDecidedAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<DecisionRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dRes, cRes, pRes] = await Promise.all([
        apiRequest<{ items: DecisionRecord[] }>('/api/decisions'),
        apiRequest<{ items: Category[] }>('/api/categories'),
        apiRequest<{ items: Project[] }>('/api/projects'),
      ]);
      setDecisions(dRes.items);
      setCategories(cRes.items.filter((c) => !c.is_archived));
      setProjects(pRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar decisões.');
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
    setContext('');
    setDecisionMade('');
    setRationale('');
    setCategoryId('');
    setProjectId('');
    setDecidedAt(new Date().toISOString().slice(0, 10));
    setModalOpen(true);
  };

  const openEdit = (dec: DecisionRecord) => {
    setEditing(dec);
    setTitle(dec.title);
    setContext(dec.context ?? '');
    setDecisionMade(dec.decision_made);
    setRationale(dec.rationale ?? '');
    setCategoryId(dec.category_id ?? '');
    setProjectId(dec.project_id ?? '');
    setDecidedAt(dec.decided_at ? dec.decided_at.slice(0, 10) : new Date().toISOString().slice(0, 10));
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2 || decisionMade.trim().length < 2) return;
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        context: context.trim() || null,
        decision_made: decisionMade.trim(),
        rationale: rationale.trim() || null,
        category_id: categoryId || null,
        project_id: projectId || null,
        decided_at: decidedAt ? `${decidedAt}T12:00:00Z` : null,
        origin_type: editing?.origin_type ?? 'owner_confirmed',
        validation_status: editing?.validation_status ?? 'validated',
        privacy_level: editing?.privacy_level ?? 'private',
      };
      if (editing) {
        await apiRequest(`/api/decisions/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback('Decisão atualizada.');
      } else {
        await apiRequest('/api/decisions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback('Decisão registrada com histórico e justificativa.');
      }
      setModalOpen(false);
      setEditing(null);
      setTitle('');
      setContext('');
      setDecisionMade('');
      setRationale('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar decisão.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/decisions/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setFeedback(`Decisão "${deleteTarget.title}" excluída.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir decisão.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Registro de Decisões
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Histórico estruturado de decisões técnicas, operacionais e pessoais com contexto e justificativa.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Registrar decisão</span>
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
      ) : decisions.length === 0 ? (
        <EmptyState
          title="Nenhuma decisão registrada"
          description="Documente escolhas importantes de projetos, engenharia, carreira ou organização pessoal para consulta futura."
          action={
            <button
              type="button"
              onClick={openCreate}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Registrar primeira decisão
            </button>
          }
        />
      ) : (
        <div className="space-y-4">
          {decisions.map((dec) => (
            <article
              key={dec.id}
              className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <GitCommitHorizontal className="h-3.5 w-3.5" />
                    <span className="font-mono tabular-nums">{formatDateBR(dec.decided_at)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{ORIGIN_LABELS[dec.origin_type]}</span>
                    {dec.category_name && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{dec.category_name}</span>
                      </>
                    )}
                    {dec.project_title && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Projeto: {dec.project_title}</span>
                      </>
                    )}
                  </div>

                  <h3 className="mt-2 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    {dec.title}
                  </h3>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(dec)}
                    aria-label="Editar decisão"
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(dec)}
                    aria-label="Excluir decisão"
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-3 space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
                <div>
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Decisão tomada:{' '}
                  </span>
                  <span className="whitespace-pre-wrap">{dec.decision_made}</span>
                </div>
                {dec.context && (
                  <div>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Contexto:{' '}
                    </span>
                    <span className="whitespace-pre-wrap">{dec.context}</span>
                  </div>
                )}
                {dec.rationale && (
                  <div>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Justificativa:{' '}
                    </span>
                    <span className="whitespace-pre-wrap">{dec.rationale}</span>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        title={editing ? 'Editar decisão' : 'Registrar decisão'}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Título da decisão *
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Data
              </label>
              <input
                type="date"
                value={decidedAt}
                onChange={(e) => setDecidedAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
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
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Decisão tomada *
            </label>
            <textarea
              required
              rows={3}
              value={decisionMade}
              onChange={(e) => setDecisionMade(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Contexto
            </label>
            <textarea
              rows={2}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Justificativa / critérios
            </label>
            <textarea
              rows={2}
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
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
              {saving ? 'Salvando...' : editing ? 'Salvar alterações' : 'Registrar decisão'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Excluir decisão"
        message={`Deseja excluir permanentemente a decisão "${deleteTarget?.title}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        destructive
        loading={deleting}
      />
    </div>
  );
}
