import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import type { Category } from '../types/archive';

export function CategoriesPage() {
  const { systemStatus } = useAuth();
  const [categories, setCategories] = useState<Category[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [description, setDescription] = useState('');
  const [sortOrder, setSortOrder] = useState(1);
  const [saving, setSaving] = useState(false);

  const [archiveTarget, setArchiveTarget] = useState<Category | null>(null);
  const [archiving, setArchiving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Category | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: Category[] }>('/api/categories');
      setCategories(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar categorias.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreate = () => {
    setEditing(null);
    setCode('');
    setName('');
    setParentId('');
    setDescription('');
    setSortOrder(categories.length + 1);
    setModalOpen(true);
  };

  const openEdit = (cat: Category) => {
    setEditing(cat);
    setCode(cat.code ?? '');
    setName(cat.name);
    setParentId(cat.parent_id ?? '');
    setDescription(cat.description ?? '');
    setSortOrder(cat.sort_order);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return;
    setSaving(true);
    try {
      const payload = {
        code: code.trim() || null,
        name: name.trim(),
        parent_id: parentId || null,
        description: description.trim() || null,
        sort_order: Number(sortOrder) || 0,
        privacy_level: 'private',
      };
      if (editing) {
        await apiRequest(`/api/categories/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback('Categoria atualizada.');
      } else {
        await apiRequest('/api/categories', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback('Categoria criada.');
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar categoria.');
    } finally {
      setSaving(false);
    }
  };

  const handleReorder = async (cat: Category, delta: number) => {
    try {
      await apiRequest(`/api/categories/${cat.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          parent_id: cat.parent_id,
          code: cat.code,
          name: cat.name,
          description: cat.description,
          sort_order: Math.max(0, cat.sort_order + delta),
          is_archived: cat.is_archived,
          privacy_level: cat.privacy_level,
        }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao reordenar categoria.');
    }
  };

  const handleConfirmArchive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await apiRequest(`/api/categories/${archiveTarget.id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ is_archived: !archiveTarget.is_archived }),
      });
      setFeedback(
        archiveTarget.is_archived ? 'Categoria restaurada.' : 'Categoria arquivada.'
      );
      setArchiveTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar status.');
    } finally {
      setArchiving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/categories/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setFeedback(`Categoria "${deleteTarget.name}" excluída.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir categoria.');
    } finally {
      setDeleting(false);
    }
  };

  const visible = categories.filter((c) => (showArchived ? true : !c.is_archived));
  const rootCategories = visible.filter((c) => !c.parent_id);
  const childrenMap = new Map<string, Category[]>();
  for (const cat of visible) {
    if (cat.parent_id) {
      const list = childrenMap.get(cat.parent_id) ?? [];
      list.push(cat);
      childrenMap.set(cat.parent_id, list);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Categorias e Subcategorias
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Estrutura hierárquica privada por padrão. Adicione, edite, reordene ou arquive categorias.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Mostrar arquivadas</span>
          </label>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Nova categoria</span>
          </button>
        </div>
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
      ) : visible.length === 0 ? (
        <EmptyState
          title="Nenhuma categoria encontrada"
          description={
            systemStatus?.database.provider === 'firestore'
              ? 'Entre com sua conta Google para carregar as 12 categorias iniciais ou crie uma nova categoria manualmente.'
              : 'Execute as migrations para carregar as 12 categorias iniciais ou crie uma nova categoria manualmente.'
          }
        />
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623]">
          {rootCategories.map((cat) => {
            const subcats = childrenMap.get(cat.id) ?? [];
            return (
              <div key={cat.id} className={cat.is_archived ? 'opacity-60' : ''}>
                <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {cat.code && (
                        <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400">
                          {cat.code}
                        </span>
                      )}
                      <h3 className="font-medium text-slate-900 dark:text-slate-100">
                        {cat.name}
                      </h3>
                      {cat.is_archived && (
                        <span className="text-xs text-amber-700 dark:text-amber-400">
                          · Arquivada
                        </span>
                      )}
                    </div>
                    {cat.description && (
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {cat.description}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="mr-2 font-mono text-xs tabular-nums text-slate-400">
                      Ordem {cat.sort_order}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleReorder(cat, -1)}
                      aria-label="Mover para cima"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReorder(cat, 1)}
                      aria-label="Mover para baixo"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(cat)}
                      aria-label="Editar categoria"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setArchiveTarget(cat)}
                      aria-label={cat.is_archived ? 'Restaurar categoria' : 'Arquivar categoria'}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {cat.is_archived ? (
                        <ArchiveRestore className="h-4 w-4" />
                      ) : (
                        <Archive className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(cat)}
                      aria-label="Excluir categoria"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {subcats.length > 0 && (
                  <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-2.5 pl-10 dark:border-slate-800/80 dark:bg-slate-900/40">
                    {subcats.map((sub) => (
                      <div
                        key={sub.id}
                        className="flex items-center justify-between py-2 text-sm"
                      >
                        <div>
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {sub.code ? `${sub.code} — ${sub.name}` : sub.name}
                          </span>
                          {sub.description && (
                            <span className="ml-2 text-xs text-slate-500">{sub.description}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(sub)}
                            className="rounded p-1 text-slate-400 hover:text-slate-700"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setArchiveTarget(sub)}
                            aria-label="Arquivar subcategoria"
                            className="rounded p-1 text-slate-400 hover:text-slate-700"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(sub)}
                            aria-label="Excluir subcategoria"
                            className="rounded p-1 text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar categoria' : 'Nova categoria ou subcategoria'}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Código (ex.: 13)
              </label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Nome *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Categoria pai (para subcategoria)
              </label>
              <select
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Categoria principal</option>
                {categories
                  .filter((c) => !c.parent_id && c.id !== editing?.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code ? `${c.code} — ${c.name}` : c.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Ordem de exibição
              </label>
              <input
                type="number"
                min={0}
                value={sortOrder}
                onChange={(e) => setSortOrder(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Descrição
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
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
              {saving ? 'Salvando...' : 'Salvar categoria'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        onClose={() => setArchiveTarget(null)}
        onConfirm={() => void handleConfirmArchive()}
        title={archiveTarget?.is_archived ? 'Restaurar categoria' : 'Arquivar categoria'}
        message={
          archiveTarget?.is_archived
            ? `Deseja restaurar a categoria "${archiveTarget.name}" para uso ativo?`
            : `Deseja arquivar a categoria "${archiveTarget?.name}"? Os registros vinculados não serão excluídos.`
        }
        confirmLabel={archiveTarget?.is_archived ? 'Restaurar' : 'Arquivar'}
        loading={archiving}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Excluir categoria"
        message={`Deseja excluir permanentemente a categoria "${deleteTarget?.name}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        destructive
        loading={deleting}
      />
    </div>
  );
}
