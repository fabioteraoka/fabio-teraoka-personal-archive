import crypto from 'crypto';
import { z } from 'zod';
import type {
  AiIngestionQueueItem,
  AiIngestionScope,
  AiIngestionTargetKind,
  AiIntegrationKey,
  AiSourceApp,
} from '../../types/archive.ts';
import {
  createAiIngestionQueueRecord,
  createAiIntegrationKeyRecord,
  findAiIntegrationKeyByHash,
  findDuplicateAiIngestionItem,
  getAiIngestionQueueRecord,
  listAiIngestionQueueRecords,
  listAiIntegrationKeys,
  markAiIngestionReviewed,
  revokeAiIntegrationKeyRecord,
  touchAiIntegrationKeyLastUsed,
  type StoredAiIntegrationKeyRow,
} from '../repositories/aiIngestionRepository.ts';
import { recordAuditLog } from '../repositories/auditRepository.ts';
import { createConversation } from '../repositories/conversationRepository.ts';
import { createKnowledgeNote } from '../repositories/knowledgeDecisionRepository.ts';
import { createDocument } from '../repositories/sourceDocumentRepository.ts';

export const AiSourceAppSchema = z.enum(['chatgpt', 'gemini', 'grok', 'claude', 'custom']);
export const AiScopeSchema = z.enum([
  'ingest:conversation',
  'ingest:knowledge',
  'ingest:document',
]);

export const CreateAiKeyInputSchema = z.object({
  name: z.string().trim().min(2, 'Informe um nome para identificar a credencial.').max(120),
  source_app: AiSourceAppSchema,
  scopes: z.array(AiScopeSchema).min(1, 'Selecione ao menos um escopo de permissão.'),
  expires_in_days: z.coerce.number().int().min(1).max(365).nullable().optional(),
});

export const AiIngestPayloadSchema = z.object({
  source_app: AiSourceAppSchema,
  external_id: z
    .string()
    .trim()
    .min(1, 'external_id é obrigatório para rastreabilidade e idempotência.')
    .max(200),
  target_kind: z.enum(['conversation', 'knowledge_note', 'document']),
  title: z.string().trim().min(2, 'O título do registro é obrigatório.').max(240),
  captured_at: z
    .string()
    .datetime({ offset: true, message: 'captured_at deve estar em formato ISO-8601 com fuso.' })
    .optional(),
  summary: z.string().trim().max(20000).nullable().optional(),
  content: z.string().trim().max(150000).nullable().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'system', 'tool']),
        content: z.string().trim().min(1).max(100000),
        author_name: z.string().trim().max(120).nullable().optional(),
        timestamp: z.string().trim().max(40).nullable().optional(),
      })
    )
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type AiIngestPayload = z.infer<typeof AiIngestPayloadSchema>;

const REQUIRED_SCOPE_BY_TARGET: Record<AiIngestionTargetKind, AiIngestionScope> = {
  conversation: 'ingest:conversation',
  knowledge_note: 'ingest:knowledge',
  decision: 'ingest:decision',
  document: 'ingest:document',
};

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function generatePlaintextApiKey(): {
  rawKey: string;
  prefix: string;
  keyHash: string;
} {
  const random = crypto.randomBytes(24).toString('hex');
  const rawKey = `ftia_${random}`;
  return {
    rawKey,
    prefix: rawKey.slice(0, 13),
    keyHash: hashApiKey(rawKey),
  };
}

export interface AiIngestionServiceDeps {
  findKeyByHash?: (keyHash: string) => Promise<StoredAiIntegrationKeyRow | null>;
  touchKeyLastUsed?: (id: string) => Promise<void>;
  findDuplicate?: typeof findDuplicateAiIngestionItem;
  createQueueRecord?: typeof createAiIngestionQueueRecord;
  getQueueRecord?: typeof getAiIngestionQueueRecord;
  markReviewed?: typeof markAiIngestionReviewed;
  createConversation?: typeof createConversation;
  createKnowledgeNote?: typeof createKnowledgeNote;
  createDocument?: typeof createDocument;
  recordAuditLog?: typeof recordAuditLog;
}

export interface KeyAuthResult {
  authorized: boolean;
  statusCode?: number;
  error?: string;
  message?: string;
  key?: StoredAiIntegrationKeyRow;
}

export async function authenticateAiIntegrationKey(
  authHeader: string | undefined,
  requiredScope: AiIngestionScope,
  sourceApp: AiSourceApp,
  deps: AiIngestionServiceDeps = {}
): Promise<KeyAuthResult> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'API_KEY_REQUIRED',
      message: 'Credencial individual de integração obrigatória (Authorization: Bearer <chave>).',
    };
  }

  const rawKey = authHeader.slice('Bearer '.length).trim();
  if (!rawKey.startsWith('ftia_') || rawKey.length < 20) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'INVALID_API_KEY',
      message: 'Formato de credencial de integração inválido.',
    };
  }

  const findKey = deps.findKeyByHash ?? findAiIntegrationKeyByHash;
  const key = await findKey(hashApiKey(rawKey));

  if (!key) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'INVALID_API_KEY',
      message: 'Credencial de integração não reconhecida.',
    };
  }

  if (key.revoked_at) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'API_KEY_REVOKED',
      message: 'Esta credencial de integração foi revogada e não possui mais acesso.',
    };
  }

  if (key.expires_at && new Date(key.expires_at).getTime() <= Date.now()) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'API_KEY_EXPIRED',
      message: 'Esta credencial de integração expirou.',
    };
  }

  if (key.source_app !== sourceApp) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'SOURCE_APP_MISMATCH',
      message: `Esta credencial está vinculada à origem "${key.source_app}" e não pode enviar dados como "${sourceApp}".`,
    };
  }

  if (!key.scopes.includes(requiredScope)) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'INSUFFICIENT_SCOPE',
      message: `A credencial não possui o escopo necessário (${requiredScope}).`,
    };
  }

  return { authorized: true, key };
}

export async function createIntegrationCredential(
  params: {
    actorUserId: string | null;
    actorEmail: string | null;
    name: string;
    source_app: AiSourceApp;
    scopes: AiIngestionScope[];
    expires_in_days?: number | null;
  }
): Promise<{ credential: AiIntegrationKey; plaintextKey: string }> {
  const generated = generatePlaintextApiKey();
  const expiresAt = params.expires_in_days
    ? new Date(Date.now() + params.expires_in_days * 24 * 60 * 60 * 1000).toISOString()
    : null;

  const credential = await createAiIntegrationKeyRecord({
    name: params.name,
    source_app: params.source_app,
    key_prefix: generated.prefix,
    key_hash: generated.keyHash,
    scopes: params.scopes,
    created_by: params.actorUserId,
    expires_at: expiresAt,
  });

  await recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: 'ai_key.created',
    resourceType: 'ai_integration_key',
    resourceId: credential.id,
    summary: `Credencial de ingestão "${credential.name}" criada para origem "${credential.source_app}" (${credential.scopes.join(', ')}).`,
  });

  return {
    credential,
    plaintextKey: generated.rawKey,
  };
}

export async function revokeIntegrationCredential(params: {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
}): Promise<AiIntegrationKey | null> {
  const revoked = await revokeAiIntegrationKeyRecord(params.id);
  if (!revoked) return null;

  await recordAuditLog({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: 'ai_key.revoked',
    resourceType: 'ai_integration_key',
    resourceId: revoked.id,
    summary: `Credencial "${revoked.name}" (${revoked.source_app}) revogada.`,
  });

  return revoked;
}

export async function ingestExternalAiPayload(
  params: {
    authHeader: string | undefined;
    idempotencyKey?: string | null;
    rawBody: unknown;
  },
  deps: AiIngestionServiceDeps = {}
): Promise<
  | {
      ok: true;
      duplicate: boolean;
      item: AiIngestionQueueItem;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      message: string;
    }
> {
  const parsed = AiIngestPayloadSchema.safeParse(params.rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message ?? 'Dados de ingestão inválidos.',
    };
  }

  const payload = parsed.data;
  if (payload.target_kind === 'conversation' && (!payload.messages || payload.messages.length === 0)) {
    return {
      ok: false,
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Para target_kind="conversation", inclua ao menos uma mensagem em messages.',
    };
  }

  if (
    (payload.target_kind === 'knowledge_note' || payload.target_kind === 'document') &&
    !payload.content &&
    !payload.summary
  ) {
    return {
      ok: false,
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Inclua content ou summary com o conteúdo original enviado pela IA.',
    };
  }

  const requiredScope = REQUIRED_SCOPE_BY_TARGET[payload.target_kind];
  const auth = await authenticateAiIntegrationKey(
    params.authHeader,
    requiredScope,
    payload.source_app,
    deps
  );

  if (!auth.authorized || !auth.key) {
    return {
      ok: false,
      statusCode: auth.statusCode ?? 401,
      error: auth.error ?? 'UNAUTHORIZED',
      message: auth.message ?? 'Não autorizado.',
    };
  }

  const touchKey = deps.touchKeyLastUsed ?? touchAiIntegrationKeyLastUsed;
  const findDup = deps.findDuplicate ?? findDuplicateAiIngestionItem;
  const insertQueue = deps.createQueueRecord ?? createAiIngestionQueueRecord;
  const writeAudit = deps.recordAuditLog ?? recordAuditLog;

  await touchKey(auth.key.id);

  const normalizedIdempotency = params.idempotencyKey?.trim() || null;
  const existing = await findDup({
    source_app: payload.source_app,
    external_id: payload.external_id,
    idempotency_key: normalizedIdempotency,
  });

  if (existing) {
    await writeAudit({
      actorEmail: `integration:${auth.key.source_app}:${auth.key.key_prefix}`,
      action: 'ai_ingestion.duplicate_skipped',
      resourceType: 'ai_ingestion_queue',
      resourceId: existing.id,
      summary: `Ingestão idempotente evitou duplicidade para "${payload.source_app}:${payload.external_id}".`,
    });
    return { ok: true, duplicate: true, item: existing };
  }

  const rawContent: Record<string, unknown> = {
    source_app: payload.source_app,
    external_id: payload.external_id,
    summary: payload.summary ?? null,
    content: payload.content ?? null,
    messages: payload.messages ?? [],
    metadata: payload.metadata ?? {},
  };

  const payloadSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(rawContent), 'utf8')
    .digest('hex');

  const capturedAt = payload.captured_at ?? new Date().toISOString();

  // Toda entrada entra em fila de revisão com origin_type='ai_generated' (jamais owner_confirmed)
  const item = await insertQueue({
    integration_key_id: auth.key.id,
    source_app: payload.source_app,
    external_id: payload.external_id,
    idempotency_key: normalizedIdempotency,
    target_kind: payload.target_kind,
    title: payload.title,
    raw_content: rawContent,
    payload_sha256: payloadSha256,
    captured_at: capturedAt,
  });

  await writeAudit({
    actorEmail: `integration:${auth.key.source_app}:${auth.key.key_prefix}`,
    action: 'ai_ingestion.received',
    resourceType: 'ai_ingestion_queue',
    resourceId: item.id,
    summary: `Conteúdo recebido de "${payload.source_app}" (${payload.external_id}) enfileirado para revisão como ai_generated.`,
  });

  return { ok: true, duplicate: false, item };
}

export async function reviewAiIngestionItem(
  params: {
    id: string;
    decision: 'approve' | 'reject';
    actorUserId: string | null;
    actorEmail: string | null;
    reviewNotes?: string | null;
    categoryId?: string | null;
    projectId?: string | null;
  },
  deps: AiIngestionServiceDeps = {}
): Promise<
  | { ok: true; item: AiIngestionQueueItem }
  | { ok: false; statusCode: number; error: string; message: string }
> {
  const getItem = deps.getQueueRecord ?? getAiIngestionQueueRecord;
  const markItem = deps.markReviewed ?? markAiIngestionReviewed;
  const writeAudit = deps.recordAuditLog ?? recordAuditLog;

  const current = await getItem(params.id);
  if (!current) {
    return {
      ok: false,
      statusCode: 404,
      error: 'NOT_FOUND',
      message: 'Registro na fila de ingestão não encontrado.',
    };
  }

  if (current.review_status !== 'pending_review') {
    return {
      ok: false,
      statusCode: 409,
      error: 'ALREADY_REVIEWED',
      message: 'Este item já foi revisado anteriormente.',
    };
  }

  if (params.decision === 'reject') {
    const rejected = await markItem(current.id, {
      review_status: 'rejected',
      reviewed_by: params.actorUserId,
      review_notes: params.reviewNotes ?? null,
    });

    await writeAudit({
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      action: 'ai_ingestion.rejected',
      resourceType: 'ai_ingestion_queue',
      resourceId: current.id,
      summary: `Entrada "${current.title}" (${current.source_app}) rejeitada na revisão do proprietário.`,
    });

    return { ok: true, item: rejected ?? { ...current, review_status: 'rejected' } };
  }

  // Aprovação promove para o arquivo privado preservando origem ai_generated / reported_in_conversation (sem promover a confirmed_fact automaticamente)
  const raw = current.raw_content as {
    summary?: string | null;
    content?: string | null;
    messages?: Array<{
      role: 'user' | 'assistant' | 'system' | 'tool';
      content: string;
      author_name?: string | null;
      timestamp?: string | null;
    }>;
  };

  let promotedType: string = current.target_kind;
  let promotedId: string | null = null;

  if (current.target_kind === 'conversation') {
    const insertConv = deps.createConversation ?? createConversation;
    const msgs = Array.isArray(raw.messages) && raw.messages.length > 0
      ? raw.messages.map((m, idx) => ({
          sequence_order: idx + 1,
          role: m.role,
          author_name: m.author_name ?? null,
          content: m.content,
          message_timestamp: m.timestamp ?? current.captured_at,
        }))
      : [
          {
            sequence_order: 1,
            role: 'assistant' as const,
            author_name: current.source_app,
            content: raw.content || raw.summary || current.title,
            message_timestamp: current.captured_at,
          },
        ];

    const created = await insertConv(params.actorUserId, {
      category_id: params.categoryId ?? null,
      project_id: params.projectId ?? null,
      external_conversation_id: current.external_id,
      ai_provider: current.source_app,
      title: current.title,
      description: `Ingerido via API de integração (${current.source_app})`,
      summary: raw.summary ?? null,
      origin_type: 'ai_generated',
      validation_status: 'validated',
      privacy_level: 'private',
      conversation_started_at: current.captured_at,
      messages: msgs,
    });
    promotedType = 'conversation';
    promotedId = created.id;
  } else if (current.target_kind === 'knowledge_note') {
    const insertKnowledge = deps.createKnowledgeNote ?? createKnowledgeNote;
    const created = await insertKnowledge(params.actorUserId, {
      category_id: params.categoryId ?? null,
      project_id: params.projectId ?? null,
      title: current.title,
      description: `Ingerido via API (${current.source_app}:${current.external_id})`,
      original_content: raw.content ?? null,
      summary: raw.summary ?? null,
      interpretation: null,
      confirmed_fact: null, // Proprietário define manualmente depois, se desejar
      origin_type: 'ai_generated',
      validation_status: 'needs_review',
      privacy_level: 'private',
    });
    promotedType = 'knowledge_note';
    promotedId = created.id;
  } else {
    const insertDoc = deps.createDocument ?? createDocument;
    const created = await insertDoc(params.actorUserId, {
      category_id: params.categoryId ?? null,
      project_id: params.projectId ?? null,
      title: current.title,
      description: `Ingerido via API (${current.source_app}:${current.external_id})`,
      document_type: `ai_${current.source_app}`,
      original_content: raw.content ?? null,
      summary: raw.summary ?? null,
      origin_type: 'ai_generated',
      validation_status: 'needs_review',
      privacy_level: 'private',
      document_date: current.captured_at.slice(0, 10),
    });
    promotedType = 'document';
    promotedId = created.id;
  }

  const approved = await markItem(current.id, {
    review_status: 'approved',
    reviewed_by: params.actorUserId,
    review_notes: params.reviewNotes ?? null,
    promoted_resource_type: promotedType,
    promoted_resource_id: promotedId,
  });

  await writeAudit({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: 'ai_ingestion.approved',
    resourceType: 'ai_ingestion_queue',
    resourceId: current.id,
    summary: `Entrada "${current.title}" aprovada e promovida para ${promotedType} (${promotedId}) mantendo origin_type='ai_generated'.`,
  });

  return {
    ok: true,
    item:
      approved ?? {
        ...current,
        review_status: 'approved',
        promoted_resource_type: promotedType,
        promoted_resource_id: promotedId,
      },
  };
}

export { listAiIntegrationKeys, listAiIngestionQueueRecords };
