import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Ban, Copy, Plus } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import type {
  DecisionRecord,
  DocumentRecord,
  KnowledgeNote,
  Project,
  ShareRecord,
} from '../types/archive';
import { formatDateTimeBR, RECORD_TYPE_LABELS } from '../utilities/formatters';

export function SharesPage() {
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [knowledge, setKnowledge] = useState<KnowledgeNote[]>([]);
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [targetType, setTargetType] =
    useState<ShareRecord['target_type']>('knowledge_note');
  const [targetId, setTargetId] = useState('');
  const [publicTitle, setPublicTitle] = useState('');
  const [publicSummary, setPublicSummary] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [isListedPublicly, setIsListedPublicly] = useState(false);
  const [saving, setSaving] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<ShareRecord | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, kRes, dRes, pRes, docRes] = await Promise.all([
        apiRequest<{ items: ShareRecord[] }>('/api/shares'),
        apiRequest<{ items: KnowledgeNote[] }>('/api/knowledge'),
        apiRequest<{ items: DecisionRecord[] }>('/api/decisions'),
        apiRequest<{ items: Project[] }>('/api/projects'),
        apiRequest<{ items: DocumentRecord[] }>('/api/documents'),
      ]);
      setShares(sRes.items);
      setKnowledge(kRes.items);
      setDecisions(dRes.items);
      setProjects(pRes.items);
      setDocuments(docRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar compartilhamentos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const availableTargets =
    targetType === 'knowledge_note'
      ? knowledge.map((k) => ({ id: k.id, label: k.title, summary: k.confirmed_fact || k.summary || '' }))
      : targetType === 'decision'
      ? decisions.map((d) => ({ id: d.id, label: d.title, summary: d.decision_made }))
      : targetType === 'project'
      ? projects.map((p) => ({ id: p.id, label: p.title, summary: p.description || '' }))
      : documents.map((d) => ({ id: d.id, label: d.title, summary: d.summary || d.description || '' }));

  const handleSelectTarget = (id: string) => {
    setTargetId(id);
    const match = availableTargets.find((t) => t.id === id);
    if (match) {
      setPublicTitle(match.label);
      setPublicSummary(match.summary);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetId || publicTitle.trim().length < 2 || publicSummary.trim().length < 5) return;
    setSaving(true);
    try {
      await apiRequest('/api/shares', {
        method: 'POST',
        body: JSON.stringify({
          target_type: targetType,
          target_id: targetId,
          public_title: publicTitle.trim(),
          public_summary: publicSummary.trim(),
          expires_at: expiresAt ? `${expiresAt}T23:59:59Z` : null,
          is_listed_publicly: isListedPublicly,
        }),
      });
      setModalOpen(false);
      setTargetId('');
      setPublicTitle('');
      setPublicSummary('');
      setExpiresAt('');
      setIsListedPublicly(false);
      setFeedback('Compartilhamento seletivo criado com identificador não previsível (somente leitura, sem arquivo original).');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar compartilhamento.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await apiRequest(`/api/shares/${revokeTarget.id}/revoke`, { method: 'POST' });
      setRevokeTarget(null);
      setFeedback('Compartilhamento revogado imediatamente.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao revogar compartilhamento.');
    } finally {
      setRevoking(false);
    }
  };

  const copyShareUrl = async (token: string) => {
    const url = `${window.location.origin}/compartilhado/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback(`Link copiado: ${url}`);
    } catch {
      setFeedback(`Link gerado: ${url}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Compartilhamentos Seletivos
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Somente leitura, token criptográfico não previsível, validade opcional e revogação imediata. Arquivos originais nunca são expostos automaticamente.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Novo compartilhamento</span>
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
      ) : shares.length === 0 ? (
        <EmptyState
          title="Nenhum conteúdo compartilhado"
          description="Todo o arquivo permanece privado até que você selecione explicitamente um resumo ou registro para compartilhamento."
          action={
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Criar compartilhamento controlado
            </button>
          }
        />
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623]">
          {shares.map((share) => {
            const isRevoked = Boolean(share.revoked_at);
            const isExpired = Boolean(
              share.expires_at && new Date(share.expires_at).getTime() < Date.now()
            );
            return (
              <div
                key={share.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {share.public_title}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>{RECORD_TYPE_LABELS[share.target_type] ?? share.target_type}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {isRevoked
                        ? 'Revogado'
                        : isExpired
                        ? 'Expirado'
                        : share.is_listed_publicly
                        ? 'Listado na área pública'
                        : 'Acesso por link privado'}
                    </span>
                    {share.expires_at && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          Expira em {formatDateTimeBR(share.expires_at)}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {!isRevoked && !isExpired && (
                    <button
                      type="button"
                      onClick={() => void copyShareUrl(share.share_token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copiar link</span>
                    </button>
                  )}
                  {!isRevoked && (
                    <button
                      type="button"
                      onClick={() => setRevokeTarget(share)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      <span>Revogar</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Criar compartilhamento seletivo"
        description="Apenas o título e o resumo editado abaixo ficam visíveis em modo leitura. Documentos originais nunca são publicados automaticamente."
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Tipo de registro
              </label>
              <select
                value={targetType}
                onChange={(e) => {
                  setTargetType(e.target.value as ShareRecord['target_type']);
                  setTargetId('');
                }}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="knowledge_note">Conhecimento</option>
                <option value="decision">Decisão</option>
                <option value="project">Projeto</option>
                <option value="document_summary">Resumo de documento</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Registro selecionado *
              </label>
              <select
                required
                value={targetId}
                onChange={(e) => handleSelectTarget(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Selecione...</option>
                {availableTargets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Título público *
            </label>
            <input
              type="text"
              required
              value={publicTitle}
              onChange={(e) => setPublicTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Resumo autorizado para leitura *
            </label>
            <textarea
              required
              rows={4}
              value={publicSummary}
              onChange={(e) => setPublicSummary(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Prazo de validade (opcional)
              </label>
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={isListedPublicly}
                  onChange={(e) => setIsListedPublicly(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Listar na página inicial da área pública</span>
              </label>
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
              {saving ? 'Gerando...' : 'Gerar compartilhamento'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevoke()}
        title="Revogar compartilhamento"
        message={`Deseja revogar imediatamente o link de "${revokeTarget?.public_title}"? Qualquer pessoa com o link perderá o acesso.`}
        confirmLabel="Revogar acesso"
        destructive
        loading={revoking}
      />
    </div>
  );
}
