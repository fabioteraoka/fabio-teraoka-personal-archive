import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../components/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { apiRequest } from '../services/apiClient';
import { syncFirestoreWithAiBridge } from '../services/firestoreArchiveStore';
import type {
  AiIngestionQueueItem,
  AiIngestionScope,
  AiIntegrationKey,
  AiSourceApp,
} from '../types/archive';
import { formatDateTimeBR, shortHash } from '../utilities/formatters';

export const AI_APP_LABELS: Record<AiSourceApp, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  grok: 'Grok',
  claude: 'Claude',
  custom: 'Outras (personalizada)',
};

export const READ_SCOPES: Array<{
  id: AiIngestionScope;
  title: string;
  description: string;
}> = [
  {
    id: 'read:authorized',
    title: 'Consultar contexto e registros autorizados',
    description: 'Lê categorias, projetos e itens não restritos (read:authorized).',
  },
];

export const WRITE_SCOPES: Array<{
  id: AiIngestionScope;
  title: string;
  description: string;
}> = [
  {
    id: 'ingest:conversation',
    title: 'Conversas e resumos',
    description: 'Cria novas conversas de IA e mensagens (ingest:conversation).',
  },
  {
    id: 'ingest:knowledge',
    title: 'Conhecimentos',
    description: 'Registra notas de conhecimento estruturadas (ingest:knowledge).',
  },
  {
    id: 'ingest:decision',
    title: 'Decisões',
    description: 'Registra decisões tomadas com contexto e justificativa (ingest:decision).',
  },
  {
    id: 'ingest:document',
    title: 'Documentos',
    description: 'Registra documentos textuais com integridade SHA-256 (ingest:document).',
  },
  {
    id: 'update:records',
    title: 'Atualizar registros existentes',
    description: 'Permite atualizar registros já enviados por external_id (update:records).',
  },
];

const ALL_SCOPES_LIST: AiIngestionScope[] = [
  ...READ_SCOPES.map((s) => s.id),
  ...WRITE_SCOPES.map((s) => s.id),
];

const SCOPE_SHORT_LABELS: Record<AiIngestionScope, string> = {
  'read:authorized': 'Consultar arquivo autorizado',
  'ingest:conversation': 'Conversas',
  'ingest:knowledge': 'Conhecimentos',
  'ingest:decision': 'Decisões',
  'ingest:document': 'Documentos',
  'update:records': 'Atualizações',
};

const TARGET_KIND_LABELS: Record<string, string> = {
  conversation: 'Conversa',
  knowledge_note: 'Conhecimento',
  decision: 'Decisão',
  document: 'Documento',
};

interface AiIntegrationsPanelProps {
  embedded?: boolean;
  onChanged?: () => void;
}

export function AiIntegrationsPanel({ embedded = false, onChanged }: AiIntegrationsPanelProps) {
  const { systemStatus, devAuthBypass, loginWithGoogle } = useAuth();
  const isFirestoreMode = systemStatus?.database.provider === 'firestore';

  const [aiKeys, setAiKeys] = useState<AiIntegrationKey[]>([]);
  const [aiQueue, setAiQueue] = useState<AiIngestionQueueItem[]>([]);
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal de criação de credencial
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyApp, setNewKeyApp] = useState<AiSourceApp>('chatgpt');
  const [newKeyScopes, setNewKeyScopes] = useState<AiIngestionScope[]>(ALL_SCOPES_LIST);
  const [newKeyAutoPublish, setNewKeyAutoPublish] = useState(true);
  const [newKeyExpiryDays, setNewKeyExpiryDays] = useState('90');
  const [formError, setFormError] = useState<string | null>(null);
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlaintextKey, setCreatedPlaintextKey] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Revogação com confirmação explícita
  const [revokeTarget, setRevokeTarget] = useState<AiIntegrationKey | null>(null);
  const [revokingKey, setRevokingKey] = useState(false);

  // Bridge sync & OpenAPI URL
  const [syncingBridge, setSyncingBridge] = useState(false);
  const [copiedOpenApi, setCopiedOpenApi] = useState(false);

  const loadAiIngestion = useCallback(async () => {
    if (!systemStatus?.database.connected || devAuthBypass) return;
    setLoadingAi(true);
    setAiError(null);
    try {
      const [keysRes, queueRes] = await Promise.all([
        apiRequest<{ items: AiIntegrationKey[] }>('/api/admin/ai-keys'),
        apiRequest<{ items: AiIngestionQueueItem[] }>('/api/admin/ai-ingestion'),
      ]);
      setAiKeys(keysRes.items);
      setAiQueue(queueRes.items);
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'Erro ao consultar credenciais e fila de ingestão.'
      );
    } finally {
      setLoadingAi(false);
    }
  }, [systemStatus?.database.connected, devAuthBypass]);

  useEffect(() => {
    void loadAiIngestion();
  }, [loadAiIngestion]);

  const openCreateModal = () => {
    setCreatedPlaintextKey(null);
    setCopiedSecret(false);
    setFormError(null);
    setNewKeyName('');
    setNewKeyApp('chatgpt');
    setNewKeyScopes(ALL_SCOPES_LIST);
    setNewKeyAutoPublish(true);
    setNewKeyExpiryDays('90');
    setKeyModalOpen(true);
  };

  const closeCreateModal = () => {
    setCreatedPlaintextKey(null);
    setCopiedSecret(false);
    setFormError(null);
    setKeyModalOpen(false);
  };

  const handleCreateKey = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = newKeyName.trim();
    if (trimmedName.length < 2) {
      setFormError('Informe um nome identificador com pelo menos 2 caracteres.');
      return;
    }
    if (newKeyScopes.length === 0) {
      setFormError('Selecione ao menos uma permissão de leitura ou gravação.');
      return;
    }

    let parsedExpiry: number | null = null;
    if (newKeyExpiryDays.trim().length > 0) {
      const days = Number.parseInt(newKeyExpiryDays.trim(), 10);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        setFormError('A expiração deve estar entre 1 e 365 dias (ou deixe em branco).');
        return;
      }
      parsedExpiry = days;
    }

    setCreatingKey(true);
    setAiError(null);
    try {
      const res = await apiRequest<{ credential: AiIntegrationKey; plaintextKey: string }>(
        '/api/admin/ai-keys',
        {
          method: 'POST',
          body: JSON.stringify({
            name: trimmedName,
            source_app: newKeyApp,
            scopes: newKeyScopes,
            auto_publish: newKeyAutoPublish,
            expires_in_days: parsedExpiry,
          }),
        }
      );
      setCreatedPlaintextKey(res.plaintextKey);
      setCopiedSecret(false);
      setNewKeyName('');
      await loadAiIngestion();
      onChanged?.();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao criar credencial de integração.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleCopyPlaintextKey = async () => {
    if (!createdPlaintextKey) return;
    try {
      await navigator.clipboard.writeText(createdPlaintextKey);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      setFormError('Não foi possível copiar automaticamente; selecione e copie o valor exibido acima.');
    }
  };

  const handleSyncBridge = async () => {
    setSyncingBridge(true);
    setAiError(null);
    setFeedback(null);
    try {
      const res = await syncFirestoreWithAiBridge();
      setFeedback(
        res.importedCount > 0
          ? `Sincronização concluída: ${res.importedCount} registro(s) sincronizado(s) com o Firestore.`
          : 'Sincronização concluída: nenhum registro pendente na ponte de ingestão.'
      );
      await loadAiIngestion();
      onChanged?.();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao sincronizar ponte de ingestão.');
    } finally {
      setSyncingBridge(false);
    }
  };

  const openApiUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/integrations/ai/openapi.json`
      : '/api/integrations/ai/openapi.json';

  const handleCopyOpenApi = async () => {
    try {
      await navigator.clipboard.writeText(openApiUrl);
      setCopiedOpenApi(true);
      setTimeout(() => setCopiedOpenApi(false), 2000);
    } catch {
      setFeedback(`URL OpenAPI: ${openApiUrl}`);
    }
  };

  const handleConfirmRevokeKey = async () => {
    if (!revokeTarget) return;
    setRevokingKey(true);
    setAiError(null);
    try {
      await apiRequest(`/api/admin/ai-keys/${revokeTarget.id}/revoke`, { method: 'POST' });
      setFeedback(`Credencial "${revokeTarget.name}" revogada imediatamente.`);
      setRevokeTarget(null);
      await loadAiIngestion();
      onChanged?.();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao revogar credencial.');
      setRevokeTarget(null);
    } finally {
      setRevokingKey(false);
    }
  };

  const handleReviewQueueItem = async (id: string, decision: 'approve' | 'reject') => {
    setAiError(null);
    try {
      await apiRequest(`/api/admin/ai-ingestion/${id}/${decision}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setFeedback(
        decision === 'approve'
          ? 'Registro aprovado e promovido ao arquivo privado com origem ai_generated preservada.'
          : 'Registro rejeitado na fila de revisão.'
      );
      await loadAiIngestion();
      onChanged?.();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao revisar item da fila.');
    }
  };

  const metrics = useMemo(() => {
    const active = aiKeys.filter((k) => !k.revoked_at);
    const revoked = aiKeys.filter((k) => Boolean(k.revoked_at));
    const autoPublishActive = active.filter((k) => k.auto_publish !== false);
    const pendingQueue = aiQueue.filter((item) => item.review_status === 'pending_review');
    return {
      activeCount: active.length,
      revokedCount: revoked.length,
      autoPublishCount: autoPublishActive.length,
      pendingCount: pendingQueue.length,
    };
  }, [aiKeys, aiQueue]);

  const toggleScope = (scopeId: AiIngestionScope, checked: boolean) => {
    setNewKeyScopes((prev) =>
      checked
        ? Array.from(new Set([...prev, scopeId]))
        : prev.filter((item) => item !== scopeId)
    );
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho / Barra de Ações */}
      <div
        className={
          embedded
            ? 'flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623] sm:flex-row sm:items-center sm:justify-between'
            : 'flex flex-col gap-4 border-b border-slate-200 pb-5 dark:border-slate-800 sm:flex-row sm:items-end sm:justify-between'
        }
      >
        <div>
          {embedded ? (
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Integrações com IAs — Credenciais e Quarentena
            </h3>
          ) : (
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              Integrações com IAs
            </h2>
          )}
          <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Emita credenciais individuais revogáveis (<code className="font-mono">ftia_...</code>) para ChatGPT, Gemini, Grok, Claude e outras integrações, com controle granular de leitura, gravação e publicação automática.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!embedded && (
            <button
              type="button"
              disabled={devAuthBypass || !systemStatus?.database.connected || loadingAi}
              onClick={() => void loadAiIngestion()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-[#0F1623] dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingAi ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          )}
          {isFirestoreMode && (
            <button
              type="button"
              disabled={devAuthBypass || !systemStatus?.database.connected || syncingBridge}
              onClick={() => void handleSyncBridge()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-[#0F1623] dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingBridge ? 'animate-spin' : ''}`} />
              <span>{syncingBridge ? 'Sincronizando...' : 'Sincronizar com API de IAs'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={devAuthBypass || !systemStatus?.database.connected}
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Nova credencial</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {/* Métricas consolidadas (sem cartões aninhados nem pills) */}
      {!devAuthBypass && systemStatus?.database.connected && (
        <section className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0F1623] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-4 py-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Credenciais ativas
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.activeCount}
            </p>
          </div>
          <div className="px-4 py-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Com publicação automática
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.autoPublishCount}
            </p>
          </div>
          <div className="px-4 py-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Pendentes na fila
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.pendingCount}
            </p>
          </div>
          <div className="px-4 py-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Credenciais revogadas
            </span>
            <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.revokedCount}
            </p>
          </div>
        </section>
      )}

      {/* Conexão OpenAPI para ChatGPT e outras IAs */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0F1623]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Como conectar o ChatGPT (GPT Action) e outras IAs
            </h4>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Importe o esquema OpenAPI abaixo nas Actions do seu ChatGPT personalizado e autentique com uma credencial <code className="font-mono">ftia_...</code> como Bearer Token. Registros restritos permanecem inacessíveis.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyOpenApi()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {copiedOpenApi ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedOpenApi ? 'URL OpenAPI copiada' : 'Copiar URL OpenAPI'}</span>
          </button>
        </div>

        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-800 break-all dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-200">
          {openApiUrl}
        </div>

        <div className="mt-4 grid gap-3 text-xs text-slate-600 dark:text-slate-300 sm:grid-cols-2">
          <div className="space-y-1">
            <p className="font-medium text-slate-800 dark:text-slate-200">
              Leitura de contexto autorizado
            </p>
            <p>
              <code className="font-mono">GET /api/integrations/ai/context</code> — lista categorias e projetos disponíveis.
            </p>
            <p>
              <code className="font-mono">GET /api/integrations/ai/records</code> — consulta conversas, conhecimentos, decisões e documentos não restritos.
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-medium text-slate-800 dark:text-slate-200">
              Gravação e atualização sem duplicidade
            </p>
            <p>
              <code className="font-mono">POST /api/integrations/ai/ingest</code> — cria ou atualiza (<code className="font-mono">operation: upsert</code>) registros ligados a categorias e projetos.
            </p>
            <p>
              <code className="font-mono">PATCH /api/integrations/ai/records/&#123;externalId&#125;</code> — atualiza registro existente mantendo rastreabilidade.
            </p>
          </div>
        </div>
      </section>

      {devAuthBypass ? (
        <EmptyState
          title="Credenciais e fila protegidas no modo de desenvolvimento"
          description="Autentique-se via Firebase Google para emitir chaves individuais revogáveis e revisar conteúdos enviados por outras IAs."
          action={
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Entrar com Google
            </button>
          }
        />
      ) : !systemStatus?.database.connected ? (
        <EmptyState
          title="Banco de dados necessário para integrações com IAs"
          description="Conecte o banco de dados para armazenar credenciais com hash SHA-256 e a fila de aprovação."
        />
      ) : loadingAi ? (
        <LoadingState label="Carregando credenciais e fila de revisão..." />
      ) : aiError ? (
        <ErrorState message={aiError} onRetry={() => void loadAiIngestion()} />
      ) : (
        <div className="space-y-6">
          {/* Credenciais individuais */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Credenciais Individuais ({aiKeys.length})
              </h4>
              <span className="font-mono text-[11px] text-slate-400">
                Segredos armazenados apenas como hash SHA-256
              </span>
            </div>

            {aiKeys.length === 0 ? (
              <EmptyState
                title="Nenhuma credencial emitida"
                description="Clique em &quot;Nova credencial&quot; para gerar uma chave ftia_ individual para ChatGPT, Gemini, Grok, Claude ou outra integração."
                action={
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Gerar primeira credencial</span>
                  </button>
                }
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                <table className="w-full min-w-[820px] text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Identificação</th>
                      <th className="px-4 py-3">Origem</th>
                      <th className="px-4 py-3">Permissões (leitura / gravação)</th>
                      <th className="px-4 py-3">Publicação automática</th>
                      <th className="px-4 py-3">Criada em</th>
                      <th className="px-4 py-3">Último uso</th>
                      <th className="px-4 py-3">Situação</th>
                      <th className="px-4 py-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {aiKeys.map((k) => {
                      const readScopes = k.scopes.filter((s) => s.startsWith('read:'));
                      const writeScopes = k.scopes.filter((s) => !s.startsWith('read:'));
                      const isExpired =
                        !k.revoked_at &&
                        Boolean(k.expires_at) &&
                        new Date(k.expires_at!).getTime() <= Date.now();

                      return (
                        <tr
                          key={k.id}
                          className="align-top transition-colors hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                        >
                          <td className="px-4 py-3">
                            <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                              {k.name}
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {k.key_prefix}…
                            </p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {AI_APP_LABELS[k.source_app] ?? k.source_app}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                            <div className="space-y-1">
                              <div>
                                <span className="font-medium text-slate-700 dark:text-slate-200">
                                  Leitura:{' '}
                                </span>
                                {readScopes.length > 0 ? (
                                  <span>
                                    {readScopes
                                      .map((s) => SCOPE_SHORT_LABELS[s] ?? s)
                                      .join(', ')}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Desabilitada</span>
                                )}
                              </div>
                              <div>
                                <span className="font-medium text-slate-700 dark:text-slate-200">
                                  Gravação:{' '}
                                </span>
                                {writeScopes.length > 0 ? (
                                  <span>
                                    {writeScopes
                                      .map((s) => SCOPE_SHORT_LABELS[s] ?? s)
                                      .join(', ')}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Somente leitura</span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            {k.auto_publish !== false ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-blue-700 dark:text-blue-400">
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                <span>Ativada</span>
                              </span>
                            ) : (
                              <span className="text-slate-600 dark:text-slate-400">
                                Desativada (fila manual)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formatDateTimeBR(k.created_at)}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {k.last_used_at ? formatDateTimeBR(k.last_used_at) : 'Nunca utilizada'}
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            {k.revoked_at ? (
                              <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
                                <XCircle className="h-3.5 w-3.5 shrink-0" />
                                <span>Revogada em {formatDateTimeBR(k.revoked_at)}</span>
                              </span>
                            ) : isExpired ? (
                              <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                                <span>Expirada em {formatDateTimeBR(k.expires_at)}</span>
                              </span>
                            ) : (
                              <div>
                                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                  <span>Ativa</span>
                                </span>
                                {k.expires_at && (
                                  <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
                                    Expira em {formatDateTimeBR(k.expires_at)}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {!k.revoked_at ? (
                              <button
                                type="button"
                                onClick={() => setRevokeTarget(k)}
                                className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                              >
                                Revogar
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Fila de quarentena para revisão */}
          <section className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Fila de Entrada para Aprovação ({aiQueue.length})
            </h4>
            {aiQueue.length === 0 ? (
              <EmptyState
                title="Nenhum item recebido na fila"
                description="Envios realizados com publicação automática desativada aparecerão aqui aguardando aprovação do proprietário."
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0F1623]">
                <table className="w-full min-w-[700px] text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Título e origem</th>
                      <th className="px-4 py-3">Destino / ID externo</th>
                      <th className="px-4 py-3">Capturado em</th>
                      <th className="px-4 py-3">Revisão</th>
                      <th className="px-4 py-3 text-right">Decisão</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {aiQueue.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3">
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                            {item.title}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {AI_APP_LABELS[item.source_app] ?? item.source_app} · {item.origin_type}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                          <span>{TARGET_KIND_LABELS[item.target_kind] ?? item.target_kind}</span>
                          {' · '}
                          <code className="font-mono text-[11px]">{item.external_id}</code>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                          {formatDateTimeBR(item.captured_at)}
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          {item.review_status === 'pending_review'
                            ? 'Pendente de aprovação'
                            : item.review_status === 'approved'
                              ? 'Aprovado'
                              : 'Rejeitado'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {item.review_status === 'pending_review' ? (
                            <div className="inline-flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => void handleReviewQueueItem(item.id, 'approve')}
                                className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                              >
                                Aprovar
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleReviewQueueItem(item.id, 'reject')}
                                className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                              >
                                Rejeitar
                              </button>
                            </div>
                          ) : (
                            <span className="font-mono text-[11px] text-slate-400">
                              {item.promoted_resource_id
                                ? `${TARGET_KIND_LABELS[item.promoted_resource_type ?? ''] ?? item.promoted_resource_type ?? 'Item'} · ${shortHash(item.promoted_resource_id)}`
                                : 'Encerrado'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Modal Criar Credencial de Ingestão de IA */}
      <Modal
        open={keyModalOpen}
        onClose={closeCreateModal}
        title={
          createdPlaintextKey
            ? 'Credencial gerada com sucesso'
            : 'Nova credencial de integração com IA'
        }
        description={
          createdPlaintextKey
            ? 'Copie e armazene este segredo agora. Ele é exibido somente uma vez e nunca é salvo em texto puro.'
            : 'Crie uma chave individual com prefixo ftia_ definindo origem, permissões de leitura/gravação e publicação automática.'
        }
      >
        {createdPlaintextKey ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              <strong>Atenção:</strong> esta credencial secreta não poderá ser recuperada ou visualizada novamente após fechar esta janela. O servidor e o Firestore armazenam apenas o prefixo identificador e o hash criptográfico SHA-256.
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Credencial secreta (Bearer Token)
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPlaintextKey()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {copiedSecret ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Copiada!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copiar credencial</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 select-all dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                {createdPlaintextKey}
              </pre>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={closeCreateModal}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
              >
                Concluir e ocultar segredo
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateKey} className="space-y-5">
            {formError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
                {formError}
              </div>
            )}

            <div>
              <label
                htmlFor="ai-key-name"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Nome identificador *
              </label>
              <input
                id="ai-key-name"
                type="text"
                required
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Ex.: ChatGPT Pessoal (GPT Actions)"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ai-key-origin"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Origem da integração *
                </label>
                <select
                  id="ai-key-origin"
                  value={newKeyApp}
                  onChange={(e) => setNewKeyApp(e.target.value as AiSourceApp)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {Object.entries(AI_APP_LABELS).map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="ai-key-expiry"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Expiração (dias, opcional)
                </label>
                <input
                  id="ai-key-expiry"
                  type="number"
                  min={1}
                  max={365}
                  value={newKeyExpiryDays}
                  onChange={(e) => setNewKeyExpiryDays(e.target.value)}
                  placeholder="Sem expiração"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            {/* Permissões de Leitura e Gravação */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Permissões por escopo *
                </span>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setNewKeyScopes(ALL_SCOPES_LIST)}
                    className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                  >
                    Leitura + gravação
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <button
                    type="button"
                    onClick={() => setNewKeyScopes(['read:authorized'])}
                    className="font-medium text-slate-600 hover:underline dark:text-slate-400"
                  >
                    Somente leitura
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <button
                    type="button"
                    onClick={() => setNewKeyScopes(WRITE_SCOPES.map((s) => s.id))}
                    className="font-medium text-slate-600 hover:underline dark:text-slate-400"
                  >
                    Somente gravação
                  </button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Permissões de leitura
                  </p>
                  <div className="mt-2.5 space-y-2.5">
                    {READ_SCOPES.map((s) => (
                      <label
                        key={s.id}
                        className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300"
                      >
                        <input
                          type="checkbox"
                          checked={newKeyScopes.includes(s.id)}
                          onChange={(e) => toggleScope(s.id, e.target.checked)}
                          className="mt-0.5 shrink-0"
                        />
                        <span>
                          <span className="block font-medium text-slate-900 dark:text-slate-100">
                            {s.title}
                          </span>
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                            {s.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Permissões de gravação
                  </p>
                  <div className="mt-2.5 space-y-2.5">
                    {WRITE_SCOPES.map((s) => (
                      <label
                        key={s.id}
                        className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300"
                      >
                        <input
                          type="checkbox"
                          checked={newKeyScopes.includes(s.id)}
                          onChange={(e) => toggleScope(s.id, e.target.checked)}
                          className="mt-0.5 shrink-0"
                        />
                        <span>
                          <span className="block font-medium text-slate-900 dark:text-slate-100">
                            {s.title}
                          </span>
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                            {s.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Publicação automática (Ativar / Desativar) */}
            <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-900/50">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Publicação automática: {newKeyAutoPublish ? 'Ativada' : 'Desativada'}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                  {newKeyAutoPublish
                    ? 'Registros enviados por esta credencial entram diretamente no arquivo com selo ai_generated e validação pendente.'
                    : 'Registros enviados por esta credencial ficam retidos na fila de aprovação (quarentena) até sua revisão manual.'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={newKeyAutoPublish}
                aria-label="Alternar publicação automática"
                onClick={() => setNewKeyAutoPublish((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  newKeyAutoPublish ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    newKeyAutoPublish ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={closeCreateModal}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creatingKey || newKeyScopes.length === 0}
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {creatingKey ? 'Gerando credencial...' : 'Gerar credencial ftia_'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Confirmação de revogação de credencial */}
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevokeKey()}
        title="Revogar credencial de integração"
        message={
          revokeTarget
            ? `Tem certeza de que deseja revogar "${revokeTarget.name}" (${AI_APP_LABELS[revokeTarget.source_app] ?? revokeTarget.source_app})? A chave deixará de autenticar imediatamente e não poderá ser reativada.`
            : ''
        }
        confirmLabel="Revogar credencial"
        destructive
        loading={revokingKey}
      />
    </div>
  );
}

export function AiIntegrationsPage() {
  return <AiIntegrationsPanel />;
}
