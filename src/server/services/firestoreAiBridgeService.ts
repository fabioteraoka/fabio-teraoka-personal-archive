import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type {
  AiIngestionScope,
  AiIngestionTargetKind,
  AiReviewStatus,
  AiSourceApp,
  OriginType,
  PrivacyLevel,
  ValidationStatus,
} from '../../types/archive.ts';

export const BridgeSourceAppSchema = z.enum(['chatgpt', 'gemini', 'grok', 'claude', 'custom']);
export const BridgeScopeSchema = z.enum([
  'ingest:conversation',
  'ingest:knowledge',
  'ingest:decision',
  'ingest:document',
  'update:records',
  'read:authorized',
]);
export const BridgeTargetKindSchema = z.enum([
  'conversation',
  'knowledge_note',
  'decision',
  'document',
]);

export const BridgeIngestInputSchema = z.object({
  operation: z.enum(['create', 'update', 'upsert']).optional().default('create'),
  source_app: BridgeSourceAppSchema.optional(),
  external_id: z
    .string()
    .trim()
    .min(1, 'external_id é obrigatório para rastreabilidade e deduplicação.')
    .max(160),
  target_kind: BridgeTargetKindSchema,
  title: z.string().trim().min(2, 'O título é obrigatório.').max(240),
  summary: z.string().trim().max(16000).nullable().optional(),
  content: z.string().trim().max(200000).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  interpretation: z.string().trim().max(16000).nullable().optional(),
  confirmed_fact: z.string().trim().max(16000).nullable().optional(),
  decision_made: z.string().trim().max(16000).nullable().optional(),
  context: z.string().trim().max(16000).nullable().optional(),
  rationale: z.string().trim().max(16000).nullable().optional(),
  decided_at: z.string().trim().max(40).nullable().optional(),
  document_type: z.string().trim().max(80).nullable().optional(),
  document_date: z.string().trim().max(40).nullable().optional(),
  category_id: z.string().trim().max(128).nullable().optional(),
  category_code: z.string().trim().max(64).nullable().optional(),
  category_name: z.string().trim().max(160).nullable().optional(),
  project_id: z.string().trim().max(128).nullable().optional(),
  project_title: z.string().trim().max(300).nullable().optional(),
  privacy_level: z.enum(['private', 'restricted', 'public_approved']).optional().default('private'),
  captured_at: z.string().trim().max(40).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant', 'system', 'tool']),
        content: z.string().trim().min(1).max(200000),
        author_name: z.string().trim().max(160).nullable().optional(),
        timestamp: z.string().trim().max(40).nullable().optional(),
      })
    )
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const BridgeUpdateInputSchema = BridgeIngestInputSchema.omit({
  external_id: true,
  operation: true,
}).extend({
  target_kind: BridgeTargetKindSchema.optional(),
  title: z.string().trim().min(2).max(240).optional(),
});

export interface BridgeKeyRecord {
  id: string;
  name: string;
  source_app: AiSourceApp;
  key_prefix: string;
  key_hash: string;
  scopes: AiIngestionScope[];
  auto_publish: boolean;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface BridgeCategorySummary {
  id: string;
  code: string | null;
  name: string;
  slug: string;
  description: string | null;
  is_archived: boolean;
}

export interface BridgeProjectSummary {
  id: string;
  title: string;
  status: string;
  category_id: string | null;
  category_name: string | null;
  description: string | null;
}

export interface BridgeAuthorizedRecord {
  id: string;
  record_type: AiIngestionTargetKind;
  external_id: string | null;
  title: string;
  summary: string | null;
  excerpt: string | null;
  category_id: string | null;
  category_name: string | null;
  project_id: string | null;
  project_title: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  source_app: string | null;
  updated_at: string;
  created_at: string;
}

export interface BridgeQueueItem {
  id: string;
  integration_key_id: string;
  source_app: AiSourceApp;
  external_id: string;
  idempotency_key: string | null;
  target_kind: AiIngestionTargetKind;
  operation: 'create' | 'update';
  auto_publish: boolean;
  title: string;
  category_id: string | null;
  category_name: string | null;
  project_id: string | null;
  project_title: string | null;
  privacy_level: PrivacyLevel;
  raw_content: Record<string, unknown>;
  payload_sha256: string;
  review_status: AiReviewStatus;
  origin_type: 'ai_generated';
  promoted_resource_type: string | null;
  promoted_resource_id: string | null;
  captured_at: string;
  created_at: string;
  updated_at: string;
  synced_to_firestore_at: string | null;
}

export interface BridgeStoreState {
  version: number;
  lastSyncedAt: string | null;
  keys: BridgeKeyRecord[];
  categories: BridgeCategorySummary[];
  projects: BridgeProjectSummary[];
  records: BridgeAuthorizedRecord[];
  queue: BridgeQueueItem[];
}

export const BridgeSyncPayloadSchema = z.object({
  keys: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(160),
        source_app: BridgeSourceAppSchema,
        key_prefix: z.string().min(4).max(32),
        key_hash: z.string().regex(/^[a-f0-9]{64}$/),
        scopes: z.array(BridgeScopeSchema).min(1),
        auto_publish: z.boolean().optional().default(true),
        expires_at: z.string().nullable().optional(),
        revoked_at: z.string().nullable().optional(),
        created_at: z.string(),
      })
    )
    .optional(),
  categories: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        code: z.string().nullable().optional(),
        name: z.string().min(1).max(160),
        slug: z.string().min(1).max(160),
        description: z.string().nullable().optional(),
        is_archived: z.boolean(),
      })
    )
    .optional(),
  projects: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        title: z.string().min(1).max(300),
        status: z.string(),
        category_id: z.string().nullable().optional(),
        category_name: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
      })
    )
    .optional(),
  records: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        record_type: BridgeTargetKindSchema,
        external_id: z.string().nullable().optional(),
        title: z.string().min(1).max(300),
        summary: z.string().nullable().optional(),
        excerpt: z.string().nullable().optional(),
        category_id: z.string().nullable().optional(),
        category_name: z.string().nullable().optional(),
        project_id: z.string().nullable().optional(),
        project_title: z.string().nullable().optional(),
        origin_type: z.enum([
          'owner_confirmed',
          'extracted_from_document',
          'reported_in_conversation',
          'ai_generated',
          'pending_validation',
        ]),
        validation_status: z.enum(['pending', 'validated', 'needs_review', 'rejected']),
        privacy_level: z.enum(['private', 'restricted', 'public_approved']),
        source_app: z.string().nullable().optional(),
        updated_at: z.string(),
        created_at: z.string(),
      })
    )
    .optional(),
});

export const BridgeAckPayloadSchema = z.object({
  acks: z.array(
    z.object({
      id: z.string().min(1).max(128),
      promoted_resource_type: z.string().nullable().optional(),
      promoted_resource_id: z.string().nullable().optional(),
      review_status: z.enum(['pending_review', 'approved', 'rejected']).optional(),
      synced_at: z.string().min(1),
    })
  ),
});

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), '.data', 'firestore-ai-bridge.json');

const REQUIRED_SCOPE_BY_TARGET: Record<AiIngestionTargetKind, AiIngestionScope> = {
  conversation: 'ingest:conversation',
  knowledge_note: 'ingest:knowledge',
  decision: 'ingest:decision',
  document: 'ingest:document',
};

function createEmptyState(): BridgeStoreState {
  return {
    version: 1,
    lastSyncedAt: null,
    keys: [],
    categories: [],
    projects: [],
    records: [],
    queue: [],
  };
}

function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function buildPayloadSha256(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

export class FirestoreAiBridgeStore {
  private readonly filePath: string;
  private state: BridgeStoreState | null = null;

  constructor(filePath: string = DEFAULT_STORE_PATH) {
    this.filePath = filePath;
  }

  private loadState(): BridgeStoreState {
    if (this.state) return this.state;

    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<BridgeStoreState>;
        this.state = {
          version: 1,
          lastSyncedAt: parsed.lastSyncedAt ?? null,
          keys: Array.isArray(parsed.keys) ? parsed.keys : [],
          categories: Array.isArray(parsed.categories) ? parsed.categories : [],
          projects: Array.isArray(parsed.projects) ? parsed.projects : [],
          records: Array.isArray(parsed.records) ? parsed.records : [],
          queue: Array.isArray(parsed.queue) ? parsed.queue : [],
        };
        return this.state;
      }
    } catch (err) {
      console.warn('[AI Bridge] Falha ao ler estado persistido:', err instanceof Error ? err.message : err);
    }

    this.state = createEmptyState();
    return this.state;
  }

  private saveState(): void {
    const state = this.loadState();
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  resetForTests(): void {
    this.state = createEmptyState();
    if (fs.existsSync(this.filePath)) {
      fs.rmSync(this.filePath, { force: true });
    }
  }

  getBridgeHealth(): {
    activeKeys: number;
    categoriesCount: number;
    projectsCount: number;
    pendingSyncCount: number;
    lastSyncedAt: string | null;
  } {
    const state = this.loadState();
    return {
      activeKeys: state.keys.filter((k) => !k.revoked_at).length,
      categoriesCount: state.categories.filter((c) => !c.is_archived).length,
      projectsCount: state.projects.length,
      pendingSyncCount: state.queue.filter((q) => !q.synced_to_firestore_at).length,
      lastSyncedAt: state.lastSyncedAt,
    };
  }

  authenticateKey(
    authHeader: string | undefined,
    requiredScopes: AiIngestionScope[],
    expectedSourceApp?: AiSourceApp
  ):
    | { ok: true; key: BridgeKeyRecord }
    | { ok: false; statusCode: number; error: string; message: string } {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return {
        ok: false,
        statusCode: 401,
        error: 'API_KEY_REQUIRED',
        message: 'Credencial individual obrigatória (Authorization: Bearer ftia_...).',
      };
    }

    const rawKey = authHeader.slice('Bearer '.length).trim();
    if (!rawKey.startsWith('ftia_') || rawKey.length < 20) {
      return {
        ok: false,
        statusCode: 401,
        error: 'INVALID_API_KEY',
        message: 'Formato de credencial inválido.',
      };
    }

    const state = this.loadState();
    const candidateHash = hashApiKey(rawKey);
    const key = state.keys.find((k) => safeEqualHex(k.key_hash, candidateHash));

    if (!key) {
      return {
        ok: false,
        statusCode: 401,
        error: 'INVALID_API_KEY',
        message:
          'Credencial não reconhecida pelo servidor. Caso a chave tenha sido criada agora, abra o painel com sua conta Google para sincronizar.',
      };
    }

    if (key.revoked_at) {
      return {
        ok: false,
        statusCode: 403,
        error: 'API_KEY_REVOKED',
        message: 'Esta credencial foi revogada e não possui mais acesso.',
      };
    }

    if (key.expires_at && new Date(key.expires_at).getTime() <= Date.now()) {
      return {
        ok: false,
        statusCode: 403,
        error: 'API_KEY_EXPIRED',
        message: 'Esta credencial expirou.',
      };
    }

    if (expectedSourceApp && key.source_app !== expectedSourceApp) {
      return {
        ok: false,
        statusCode: 403,
        error: 'SOURCE_APP_MISMATCH',
        message: `Esta credencial está vinculada à origem "${key.source_app}" e não pode operar como "${expectedSourceApp}".`,
      };
    }

    for (const scope of requiredScopes) {
      if (!key.scopes.includes(scope)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'INSUFFICIENT_SCOPE',
          message: `A credencial não possui o escopo necessário (${scope}).`,
        };
      }
    }

    key.last_used_at = new Date().toISOString();
    this.saveState();
    return { ok: true, key };
  }

  private resolveCategory(input: {
    category_id?: string | null;
    category_code?: string | null;
    category_name?: string | null;
  }): { categoryId: string | null; categoryName: string | null } {
    const state = this.loadState();
    const active = state.categories.filter((c) => !c.is_archived);

    if (input.category_id) {
      const byId = active.find((c) => c.id === input.category_id);
      if (byId) return { categoryId: byId.id, categoryName: byId.name };
    }
    if (input.category_code) {
      const targetCode = normalizeText(input.category_code);
      const byCode = active.find((c) => normalizeText(c.code) === targetCode);
      if (byCode) return { categoryId: byCode.id, categoryName: byCode.name };
    }
    if (input.category_name) {
      const targetName = normalizeText(input.category_name);
      const byName = active.find(
        (c) => normalizeText(c.name) === targetName || normalizeText(c.slug) === targetName
      );
      if (byName) return { categoryId: byName.id, categoryName: byName.name };
      return { categoryId: input.category_id ?? null, categoryName: input.category_name.trim() };
    }

    return { categoryId: input.category_id ?? null, categoryName: null };
  }

  private resolveProject(input: {
    project_id?: string | null;
    project_title?: string | null;
  }): { projectId: string | null; projectTitle: string | null } {
    const state = this.loadState();

    if (input.project_id) {
      const byId = state.projects.find((p) => p.id === input.project_id);
      if (byId) return { projectId: byId.id, projectTitle: byId.title };
    }
    if (input.project_title) {
      const targetTitle = normalizeText(input.project_title);
      const byTitle = state.projects.find((p) => normalizeText(p.title) === targetTitle);
      if (byTitle) return { projectId: byTitle.id, projectTitle: byTitle.title };
      return { projectId: input.project_id ?? null, projectTitle: input.project_title.trim() };
    }

    return { projectId: input.project_id ?? null, projectTitle: null };
  }

  syncFromFirestore(rawPayload: unknown): {
    syncedAt: string;
    pendingItems: BridgeQueueItem[];
    keyUsage: Array<{ id: string; last_used_at: string | null }>;
  } {
    const parsed = BridgeSyncPayloadSchema.parse(rawPayload);
    const state = this.loadState();
    const nowIso = new Date().toISOString();

    if (parsed.keys) {
      const lastUsedMap = new Map(state.keys.map((k) => [k.id, k.last_used_at]));
      state.keys = parsed.keys.map((k) => ({
        id: k.id,
        name: k.name,
        source_app: k.source_app,
        key_prefix: k.key_prefix,
        key_hash: k.key_hash,
        scopes: k.scopes,
        auto_publish: k.auto_publish ?? true,
        last_used_at: lastUsedMap.get(k.id) ?? null,
        expires_at: k.expires_at ?? null,
        revoked_at: k.revoked_at ?? null,
        created_at: k.created_at,
      }));
    }

    if (parsed.categories) {
      state.categories = parsed.categories.map((c) => ({
        id: c.id,
        code: c.code ?? null,
        name: c.name,
        slug: c.slug,
        description: c.description ?? null,
        is_archived: c.is_archived,
      }));
    }

    if (parsed.projects) {
      state.projects = parsed.projects.map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
        category_id: p.category_id ?? null,
        category_name: p.category_name ?? null,
        description: p.description ?? null,
      }));
    }

    if (parsed.records) {
      // Nunca armazenar registros restritos no cache da API de IAs
      state.records = parsed.records
        .filter((r) => r.privacy_level !== 'restricted')
        .map((r) => ({
          id: r.id,
          record_type: r.record_type,
          external_id: r.external_id ?? null,
          title: r.title,
          summary: r.summary ?? null,
          excerpt: r.excerpt ?? null,
          category_id: r.category_id ?? null,
          category_name: r.category_name ?? null,
          project_id: r.project_id ?? null,
          project_title: r.project_title ?? null,
          origin_type: r.origin_type,
          validation_status: r.validation_status,
          privacy_level: r.privacy_level,
          source_app: r.source_app ?? null,
          updated_at: r.updated_at,
          created_at: r.created_at,
        }));
    }

    state.lastSyncedAt = nowIso;
    this.saveState();

    const pendingItems = state.queue.filter((item) => !item.synced_to_firestore_at);
    return {
      syncedAt: nowIso,
      pendingItems,
      keyUsage: state.keys.map((k) => ({ id: k.id, last_used_at: k.last_used_at })),
    };
  }

  acknowledgeSyncedItems(rawPayload: unknown): { acknowledged: number } {
    const parsed = BridgeAckPayloadSchema.parse(rawPayload);
    const state = this.loadState();
    let count = 0;

    for (const ack of parsed.acks) {
      const target = state.queue.find((q) => q.id === ack.id);
      if (target) {
        target.synced_to_firestore_at = ack.synced_at;
        if (ack.promoted_resource_type !== undefined) {
          target.promoted_resource_type = ack.promoted_resource_type;
        }
        if (ack.promoted_resource_id !== undefined) {
          target.promoted_resource_id = ack.promoted_resource_id;
        }
        if (ack.review_status) {
          target.review_status = ack.review_status;
        }
        count += 1;
      }
    }

    if (count > 0) {
      this.saveState();
    }
    return { acknowledged: count };
  }

  getAuthorizedContext(authHeader: string | undefined):
    | {
        ok: true;
        context: {
          archive_name: string;
          last_synced_at: string | null;
          key_permissions: {
            name: string;
            source_app: AiSourceApp;
            scopes: AiIngestionScope[];
            auto_publish: boolean;
          };
          categories: BridgeCategorySummary[];
          projects: BridgeProjectSummary[];
          counts: {
            categories: number;
            projects: number;
            authorized_records: number;
          };
        };
      }
    | { ok: false; statusCode: number; error: string; message: string } {
    const auth = this.authenticateKey(authHeader, ['read:authorized']);
    if (!auth.ok) return auth;

    const state = this.loadState();
    const activeCategories = state.categories.filter((c) => !c.is_archived);
    const readableCount = this.mergeAuthorizedRecords().length;

    return {
      ok: true,
      context: {
        archive_name: 'Fábio Teraoka Personal Archive',
        last_synced_at: state.lastSyncedAt,
        key_permissions: {
          name: auth.key.name,
          source_app: auth.key.source_app,
          scopes: auth.key.scopes,
          auto_publish: auth.key.auto_publish,
        },
        categories: activeCategories,
        projects: state.projects,
        counts: {
          categories: activeCategories.length,
          projects: state.projects.length,
          authorized_records: readableCount,
        },
      },
    };
  }

  private mergeAuthorizedRecords(): BridgeAuthorizedRecord[] {
    const state = this.loadState();
    const map = new Map<string, BridgeAuthorizedRecord>();

    for (const rec of state.records) {
      if (rec.privacy_level === 'restricted') continue;
      const key = rec.external_id ? `${rec.record_type}:${rec.external_id}` : `id:${rec.id}`;
      map.set(key, rec);
    }

    // Sobrepõe ou adiciona itens mais recentes ainda na fila do bridge
    for (const q of state.queue) {
      if (q.review_status === 'rejected' || q.privacy_level === 'restricted') continue;
      const raw = q.raw_content as {
        summary?: string | null;
        content?: string | null;
        decision_made?: string | null;
        confirmed_fact?: string | null;
      };
      const excerpt =
        raw.confirmed_fact ?? raw.decision_made ?? raw.summary ?? raw.content?.slice(0, 320) ?? null;

      const key = `${q.target_kind}:${q.external_id}`;
      map.set(key, {
        id: q.promoted_resource_id ?? q.id,
        record_type: q.target_kind,
        external_id: q.external_id,
        title: q.title,
        summary: raw.summary ?? null,
        excerpt,
        category_id: q.category_id,
        category_name: q.category_name,
        project_id: q.project_id,
        project_title: q.project_title,
        origin_type: 'ai_generated',
        validation_status: 'pending',
        privacy_level: q.privacy_level,
        source_app: q.source_app,
        updated_at: q.updated_at,
        created_at: q.created_at,
      });
    }

    return Array.from(map.values()).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  queryAuthorizedRecords(
    authHeader: string | undefined,
    filters: {
      q?: string;
      record_type?: string;
      category_id?: string;
      category_code?: string;
      category_name?: string;
      project_id?: string;
      project_title?: string;
      external_id?: string;
      limit?: number;
    }
  ):
    | { ok: true; items: BridgeAuthorizedRecord[]; total: number }
    | { ok: false; statusCode: number; error: string; message: string } {
    const auth = this.authenticateKey(authHeader, ['read:authorized']);
    if (!auth.ok) return auth;

    const resolvedCat =
      filters.category_id || filters.category_code || filters.category_name
        ? this.resolveCategory({
            category_id: filters.category_id,
            category_code: filters.category_code,
            category_name: filters.category_name,
          })
        : { categoryId: null, categoryName: null };

    const resolvedProj =
      filters.project_id || filters.project_title
        ? this.resolveProject({
            project_id: filters.project_id,
            project_title: filters.project_title,
          })
        : { projectId: null, projectTitle: null };

    const qNorm = normalizeText(filters.q);
    const filtered = this.mergeAuthorizedRecords().filter((item) => {
      if (filters.record_type && item.record_type !== filters.record_type) return false;
      if (filters.external_id && item.external_id !== filters.external_id) return false;
      if (resolvedCat.categoryId && item.category_id !== resolvedCat.categoryId) return false;
      if (
        !resolvedCat.categoryId &&
        resolvedCat.categoryName &&
        normalizeText(item.category_name) !== normalizeText(resolvedCat.categoryName)
      ) {
        return false;
      }
      if (resolvedProj.projectId && item.project_id !== resolvedProj.projectId) return false;
      if (
        !resolvedProj.projectId &&
        resolvedProj.projectTitle &&
        normalizeText(item.project_title) !== normalizeText(resolvedProj.projectTitle)
      ) {
        return false;
      }
      if (qNorm) {
        const hay = normalizeText(
          `${item.title} ${item.summary ?? ''} ${item.excerpt ?? ''} ${item.category_name ?? ''} ${item.project_title ?? ''}`
        );
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    });

    const limit = Math.min(Math.max(Number(filters.limit) || 30, 1), 100);
    return {
      ok: true,
      items: filtered.slice(0, limit),
      total: filtered.length,
    };
  }

  ingestOrUpdate(params: {
    authHeader: string | undefined;
    idempotencyKey?: string | null;
    rawBody: unknown;
  }):
    | {
        ok: true;
        statusCode: number;
        duplicate: boolean;
        updated: boolean;
        item: BridgeQueueItem;
      }
    | { ok: false; statusCode: number; error: string; message: string } {
    const auth = this.authenticateKey(params.authHeader, []);
    if (!auth.ok) return auth;

    const parsed = BridgeIngestInputSchema.safeParse(params.rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Dados de ingestão inválidos.',
      };
    }

    const payload = parsed.data;
    const operation = payload.operation ?? 'create';

    if (
      payload.target_kind === 'conversation' &&
      (!payload.messages || payload.messages.length === 0) &&
      !payload.summary &&
      !payload.content
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: 'Para conversas, envie messages, summary ou content.',
      };
    }

    if (
      payload.target_kind === 'decision' &&
      !payload.decision_made &&
      !payload.content &&
      !payload.summary
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: 'Para decisões, informe decision_made (ou content/summary).',
      };
    }

    if (
      (payload.target_kind === 'knowledge_note' || payload.target_kind === 'document') &&
      !payload.content &&
      !payload.summary &&
      !payload.confirmed_fact &&
      !payload.interpretation
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: 'Informe content, summary, interpretation ou confirmed_fact.',
      };
    }

    if (payload.source_app && auth.key.source_app !== payload.source_app) {
      return {
        ok: false,
        statusCode: 403,
        error: 'SOURCE_APP_MISMATCH',
        message: `Esta credencial está vinculada à origem "${auth.key.source_app}" e não pode operar como "${payload.source_app}".`,
      };
    }

    const state = this.loadState();
    const targetScope = REQUIRED_SCOPE_BY_TARGET[payload.target_kind];
    const existingByExternal = state.queue.find(
      (q) =>
        q.external_id === payload.external_id &&
        (!payload.source_app || q.source_app === payload.source_app)
    );

    const requiredScopes: AiIngestionScope[] =
      operation === 'update'
        ? ['update:records']
        : operation === 'upsert' && existingByExternal
          ? ['update:records']
          : [targetScope];

    for (const scope of requiredScopes) {
      if (!auth.key.scopes.includes(scope)) {
        return {
          ok: false,
          statusCode: 403,
          error: 'INSUFFICIENT_SCOPE',
          message: `A credencial não possui o escopo necessário (${scope}).`,
        };
      }
    }

    const sourceApp = payload.source_app ?? auth.key.source_app;
    const normalizedIdempotency = params.idempotencyKey?.trim() || null;

    if (normalizedIdempotency) {
      const dupIdem = state.queue.find(
        (q) => q.source_app === sourceApp && q.idempotency_key === normalizedIdempotency
      );
      if (dupIdem) {
        return {
          ok: true,
          statusCode: 200,
          duplicate: true,
          updated: false,
          item: dupIdem,
        };
      }
    }

    const resolvedCat = this.resolveCategory({
      category_id: payload.category_id,
      category_code: payload.category_code,
      category_name: payload.category_name,
    });
    const resolvedProj = this.resolveProject({
      project_id: payload.project_id,
      project_title: payload.project_title,
    });

    const rawContent: Record<string, unknown> = {
      source_app: sourceApp,
      external_id: payload.external_id,
      title: payload.title,
      description: payload.description ?? null,
      summary: payload.summary ?? null,
      content: payload.content ?? null,
      interpretation: payload.interpretation ?? null,
      confirmed_fact: payload.confirmed_fact ?? null,
      decision_made: payload.decision_made ?? payload.content ?? payload.summary ?? null,
      context: payload.context ?? null,
      rationale: payload.rationale ?? null,
      decided_at: payload.decided_at ?? null,
      document_type: payload.document_type ?? `ai_${sourceApp}`,
      document_date: payload.document_date ?? null,
      category_id: resolvedCat.categoryId,
      category_name: resolvedCat.categoryName,
      project_id: resolvedProj.projectId,
      project_title: resolvedProj.projectTitle,
      messages: payload.messages ?? [],
      metadata: payload.metadata ?? {},
    };

    const payloadSha256 = buildPayloadSha256(rawContent);
    const nowIso = new Date().toISOString();
    const capturedAt = payload.captured_at ?? nowIso;

    const matchingExternal = state.queue.find(
      (q) => q.source_app === sourceApp && q.external_id === payload.external_id
    );

    if (operation === 'create') {
      const dupHash = state.queue.find(
        (q) => q.source_app === sourceApp && q.payload_sha256 === payloadSha256
      );
      if (matchingExternal || dupHash) {
        return {
          ok: true,
          statusCode: 200,
          duplicate: true,
          updated: false,
          item: (matchingExternal ?? dupHash)!,
        };
      }
    }

    if (operation === 'update' && !matchingExternal) {
      return {
        ok: false,
        statusCode: 404,
        error: 'RECORD_NOT_FOUND',
        message: `Nenhum registro encontrado para external_id "${payload.external_id}" em "${sourceApp}".`,
      };
    }

    if ((operation === 'update' || operation === 'upsert') && matchingExternal) {
      if (matchingExternal.payload_sha256 === payloadSha256) {
        return {
          ok: true,
          statusCode: 200,
          duplicate: true,
          updated: false,
          item: matchingExternal,
        };
      }

      matchingExternal.target_kind = payload.target_kind;
      matchingExternal.operation = 'update';
      matchingExternal.auto_publish = auth.key.auto_publish;
      matchingExternal.title = payload.title;
      matchingExternal.category_id = resolvedCat.categoryId;
      matchingExternal.category_name = resolvedCat.categoryName;
      matchingExternal.project_id = resolvedProj.projectId;
      matchingExternal.project_title = resolvedProj.projectTitle;
      matchingExternal.privacy_level = payload.privacy_level ?? 'private';
      matchingExternal.raw_content = rawContent;
      matchingExternal.payload_sha256 = payloadSha256;
      matchingExternal.idempotency_key = normalizedIdempotency ?? matchingExternal.idempotency_key;
      matchingExternal.updated_at = nowIso;
      matchingExternal.synced_to_firestore_at = null;
      this.saveState();

      return {
        ok: true,
        statusCode: 200,
        duplicate: false,
        updated: true,
        item: matchingExternal,
      };
    }

    const newItem: BridgeQueueItem = {
      id: crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, ''),
      integration_key_id: auth.key.id,
      source_app: sourceApp,
      external_id: payload.external_id,
      idempotency_key: normalizedIdempotency,
      target_kind: payload.target_kind,
      operation: 'create',
      auto_publish: auth.key.auto_publish,
      title: payload.title,
      category_id: resolvedCat.categoryId,
      category_name: resolvedCat.categoryName,
      project_id: resolvedProj.projectId,
      project_title: resolvedProj.projectTitle,
      privacy_level: payload.privacy_level ?? 'private',
      raw_content: rawContent,
      payload_sha256: payloadSha256,
      review_status: auth.key.auto_publish ? 'approved' : 'pending_review',
      origin_type: 'ai_generated',
      promoted_resource_type: null,
      promoted_resource_id: null,
      captured_at: capturedAt,
      created_at: nowIso,
      updated_at: nowIso,
      synced_to_firestore_at: null,
    };

    state.queue.unshift(newItem);
    this.saveState();

    return {
      ok: true,
      statusCode: 201,
      duplicate: false,
      updated: false,
      item: newItem,
    };
  }

  updateByExternalId(params: {
    authHeader: string | undefined;
    externalId: string;
    idempotencyKey?: string | null;
    rawBody: unknown;
  }):
    | {
        ok: true;
        statusCode: number;
        duplicate: boolean;
        updated: boolean;
        item: BridgeQueueItem;
      }
    | { ok: false; statusCode: number; error: string; message: string } {
    const parsed = BridgeUpdateInputSchema.safeParse(params.rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        statusCode: 400,
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Dados de atualização inválidos.',
      };
    }

    const auth = this.authenticateKey(
      params.authHeader,
      ['update:records'],
      parsed.data.source_app
    );
    if (!auth.ok) return auth;

    const state = this.loadState();
    const sourceApp = parsed.data.source_app ?? auth.key.source_app;
    const existing = state.queue.find(
      (q) => q.source_app === sourceApp && q.external_id === params.externalId
    );
    if (!existing) {
      return {
        ok: false,
        statusCode: 404,
        error: 'RECORD_NOT_FOUND',
        message: `Registro "${params.externalId}" não encontrado para "${sourceApp}".`,
      };
    }

    const prevRaw = existing.raw_content as Record<string, unknown>;
    const mergedBody = {
      operation: 'update' as const,
      source_app: sourceApp,
      external_id: params.externalId,
      target_kind: parsed.data.target_kind ?? existing.target_kind,
      title: parsed.data.title ?? existing.title,
      summary:
        parsed.data.summary !== undefined ? parsed.data.summary : (prevRaw.summary as string | null),
      content:
        parsed.data.content !== undefined ? parsed.data.content : (prevRaw.content as string | null),
      description:
        parsed.data.description !== undefined
          ? parsed.data.description
          : (prevRaw.description as string | null),
      interpretation:
        parsed.data.interpretation !== undefined
          ? parsed.data.interpretation
          : (prevRaw.interpretation as string | null),
      confirmed_fact:
        parsed.data.confirmed_fact !== undefined
          ? parsed.data.confirmed_fact
          : (prevRaw.confirmed_fact as string | null),
      decision_made:
        parsed.data.decision_made !== undefined
          ? parsed.data.decision_made
          : (prevRaw.decision_made as string | null),
      context:
        parsed.data.context !== undefined ? parsed.data.context : (prevRaw.context as string | null),
      rationale:
        parsed.data.rationale !== undefined
          ? parsed.data.rationale
          : (prevRaw.rationale as string | null),
      decided_at:
        parsed.data.decided_at !== undefined
          ? parsed.data.decided_at
          : (prevRaw.decided_at as string | null),
      document_type:
        parsed.data.document_type !== undefined
          ? parsed.data.document_type
          : (prevRaw.document_type as string | null),
      document_date:
        parsed.data.document_date !== undefined
          ? parsed.data.document_date
          : (prevRaw.document_date as string | null),
      category_id:
        parsed.data.category_id !== undefined ? parsed.data.category_id : existing.category_id,
      category_code: parsed.data.category_code,
      category_name:
        parsed.data.category_name !== undefined ? parsed.data.category_name : existing.category_name,
      project_id:
        parsed.data.project_id !== undefined ? parsed.data.project_id : existing.project_id,
      project_title:
        parsed.data.project_title !== undefined ? parsed.data.project_title : existing.project_title,
      privacy_level: parsed.data.privacy_level ?? existing.privacy_level,
      messages: parsed.data.messages ?? (prevRaw.messages as unknown[]),
      metadata: parsed.data.metadata ?? (prevRaw.metadata as Record<string, unknown>),
    };

    return this.ingestOrUpdate({
      authHeader: params.authHeader,
      idempotencyKey: params.idempotencyKey,
      rawBody: mergedBody,
    });
  }
}

export const firestoreAiBridge = new FirestoreAiBridgeStore();

export function buildAiIntegrationOpenApiSpec(baseUrl: string): Record<string, unknown> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return {
    openapi: '3.1.0',
    info: {
      title: 'Fábio Teraoka Personal Archive — AI Integration API',
      version: '1.0.0',
      description:
        'API privada autenticada por credencial individual (Bearer ftia_...) para o ChatGPT e outras IAs registrarem conversas, conhecimentos, decisões e documentos, atualizarem registros sem duplicidade e consultarem informações autorizadas.',
    },
    servers: [{ url: cleanBase }],
    security: [{ BearerAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Chave individual revogável emitida no painel Administração (prefixo ftia_).',
        },
      },
    },
    paths: {
      '/api/integrations/ai/context': {
        get: {
          operationId: 'getArchiveContext',
          summary: 'Consultar categorias, projetos e permissões da credencial',
          description:
            'Retorna as categorias ativas e projetos cadastrados para relacionar corretamente novos registros. Exige escopo read:authorized.',
          responses: {
            '200': {
              description: 'Contexto autorizado do arquivo pessoal.',
            },
          },
        },
      },
      '/api/integrations/ai/records': {
        get: {
          operationId: 'searchAuthorizedRecords',
          summary: 'Consultar registros autorizados do arquivo pessoal',
          description:
            'Pesquisa conversas, conhecimentos, decisões e documentos não restritos. Exige escopo read:authorized.',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Termo de busca' },
            {
              name: 'record_type',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['conversation', 'knowledge_note', 'decision', 'document'],
              },
            },
            { name: 'category_code', in: 'query', schema: { type: 'string' } },
            { name: 'category_name', in: 'query', schema: { type: 'string' } },
            { name: 'project_title', in: 'query', schema: { type: 'string' } },
            { name: 'external_id', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          ],
          responses: {
            '200': { description: 'Lista de registros autorizados.' },
          },
        },
      },
      '/api/integrations/ai/ingest': {
        post: {
          operationId: 'ingestArchiveRecord',
          summary: 'Criar ou atualizar conversa, conhecimento, decisão ou documento',
          description:
            'Registra ou atualiza (operation=create|update|upsert) itens com deduplicação por external_id, Idempotency-Key e SHA-256, vinculando categoria e projeto e preservando origem ai_generated.',
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['external_id', 'target_kind', 'title'],
                  properties: {
                    operation: {
                      type: 'string',
                      enum: ['create', 'update', 'upsert'],
                      default: 'create',
                    },
                    source_app: {
                      type: 'string',
                      enum: ['chatgpt', 'gemini', 'grok', 'claude', 'custom'],
                    },
                    external_id: { type: 'string' },
                    target_kind: {
                      type: 'string',
                      enum: ['conversation', 'knowledge_note', 'decision', 'document'],
                    },
                    title: { type: 'string' },
                    summary: { type: 'string' },
                    content: { type: 'string' },
                    interpretation: { type: 'string' },
                    confirmed_fact: { type: 'string' },
                    decision_made: { type: 'string' },
                    context: { type: 'string' },
                    rationale: { type: 'string' },
                    decided_at: { type: 'string' },
                    category_code: { type: 'string' },
                    category_name: { type: 'string' },
                    category_id: { type: 'string' },
                    project_title: { type: 'string' },
                    project_id: { type: 'string' },
                    messages: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['role', 'content'],
                        properties: {
                          role: {
                            type: 'string',
                            enum: ['user', 'assistant', 'system', 'tool'],
                          },
                          content: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Registro criado.' },
            '200': { description: 'Registro atualizado ou duplicidade ignorada com segurança.' },
          },
        },
      },
      '/api/integrations/ai/records/{externalId}': {
        patch: {
          operationId: 'updateArchiveRecord',
          summary: 'Atualizar parcialmente registro existente por external_id',
          description: 'Atualiza campos de um registro já enviado por esta integração. Exige escopo update:records.',
          parameters: [
            { name: 'externalId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    description: { type: 'string' },
                    summary: { type: 'string' },
                    content: { type: 'string' },
                    interpretation: { type: 'string' },
                    confirmed_fact: { type: 'string' },
                    decision_made: { type: 'string' },
                    context: { type: 'string' },
                    rationale: { type: 'string' },
                    decided_at: { type: 'string' },
                    document_type: { type: 'string' },
                    document_date: { type: 'string' },
                    category_id: { type: 'string' },
                    category_code: { type: 'string' },
                    category_name: { type: 'string' },
                    project_id: { type: 'string' },
                    project_title: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Registro atualizado.' },
            '404': { description: 'Registro não encontrado.' },
          },
        },
        put: {
          operationId: 'replaceArchiveRecord',
          summary: 'Atualizar registro existente por external_id via PUT',
          description: 'Atualiza campos de um registro já enviado por esta integração. Exige escopo update:records.',
          parameters: [
            { name: 'externalId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    description: { type: 'string' },
                    summary: { type: 'string' },
                    content: { type: 'string' },
                    interpretation: { type: 'string' },
                    confirmed_fact: { type: 'string' },
                    decision_made: { type: 'string' },
                    context: { type: 'string' },
                    rationale: { type: 'string' },
                    decided_at: { type: 'string' },
                    document_type: { type: 'string' },
                    document_date: { type: 'string' },
                    category_id: { type: 'string' },
                    category_code: { type: 'string' },
                    category_name: { type: 'string' },
                    project_id: { type: 'string' },
                    project_title: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Registro atualizado.' },
            '404': { description: 'Registro não encontrado.' },
          },
        },
      },
    },
  };
}
