import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAiIntegrationOpenApiSpec,
  FirestoreAiBridgeStore,
} from '../../src/server/services/firestoreAiBridgeService.ts';
import type { AiIngestionScope, AiSourceApp } from '../../src/types/archive.ts';

function sha256(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function makeTempStore(): { store: FirestoreAiBridgeStore; cleanup: () => void } {
  const filePath = path.join(
    os.tmpdir(),
    `ftpa-ai-bridge-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
  );
  const store = new FirestoreAiBridgeStore(filePath);
  return {
    store,
    cleanup: () => store.resetForTests(),
  };
}

function seedKeyAndContext(
  store: FirestoreAiBridgeStore,
  options: {
    rawKey?: string;
    source_app?: AiSourceApp;
    scopes?: AiIngestionScope[];
    auto_publish?: boolean;
    revoked_at?: string | null;
    expires_at?: string | null;
  } = {}
): string {
  const rawKey = options.rawKey ?? `ftia_test_${crypto.randomBytes(16).toString('hex')}`;
  store.syncFromFirestore({
    keys: [
      {
        id: 'key_chatgpt_1',
        name: 'ChatGPT Pessoal',
        source_app: options.source_app ?? 'chatgpt',
        key_prefix: rawKey.slice(0, 13),
        key_hash: sha256(rawKey),
        scopes: options.scopes ?? [
          'ingest:conversation',
          'ingest:knowledge',
          'ingest:decision',
          'ingest:document',
          'update:records',
          'read:authorized',
        ],
        auto_publish: options.auto_publish ?? true,
        revoked_at: options.revoked_at ?? null,
        expires_at: options.expires_at ?? null,
        created_at: '2026-11-01T10:00:00.000Z',
      },
    ],
    categories: [
      {
        id: 'cat_02',
        code: '02',
        name: 'Projetos e tecnologia',
        slug: '02-projetos-e-tecnologia',
        description: 'Arquitetura e sistemas',
        is_archived: false,
      },
      {
        id: 'cat_archived',
        code: '99',
        name: 'Arquivada',
        slug: '99-arquivada',
        description: null,
        is_archived: true,
      },
    ],
    projects: [
      {
        id: 'proj_archive',
        title: 'Personal Archive',
        status: 'active',
        category_id: 'cat_02',
        category_name: 'Projetos e tecnologia',
        description: 'Arquivo pessoal estruturado',
      },
    ],
    records: [
      {
        id: 'rec_public_note',
        record_type: 'knowledge_note',
        external_id: null,
        title: 'Arquitetura Firestore',
        summary: 'Resumo visível para IAs autorizadas',
        excerpt: 'Detalhe técnico autorizado',
        category_id: 'cat_02',
        category_name: 'Projetos e tecnologia',
        project_id: 'proj_archive',
        project_title: 'Personal Archive',
        origin_type: 'owner_confirmed',
        validation_status: 'validated',
        privacy_level: 'private',
        source_app: null,
        updated_at: '2026-11-10T10:00:00.000Z',
        created_at: '2026-11-10T10:00:00.000Z',
      },
      {
        id: 'rec_secret',
        record_type: 'document',
        external_id: null,
        title: 'Documento Restrito',
        summary: 'Não pode aparecer para IAs externas',
        excerpt: 'Segredo restrito',
        category_id: 'cat_02',
        category_name: 'Projetos e tecnologia',
        project_id: null,
        project_title: null,
        origin_type: 'owner_confirmed',
        validation_status: 'validated',
        privacy_level: 'restricted',
        source_app: null,
        updated_at: '2026-11-11T10:00:00.000Z',
        created_at: '2026-11-11T10:00:00.000Z',
      },
    ],
  });
  return rawKey;
}

test('[Unitário] FirestoreAiBridgeStore: rejeita chave ausente, inválida, revogada, expirada e origem incorreta', () => {
  const { store, cleanup } = makeTempStore();
  try {
    const rawKey = seedKeyAndContext(store);

    const missing = store.authenticateKey(undefined, ['read:authorized']);
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.statusCode, 401);

    const badFormat = store.authenticateKey('Bearer invalid_key', ['read:authorized']);
    assert.equal(badFormat.ok, false);
    if (!badFormat.ok) assert.equal(badFormat.statusCode, 401);

    const mismatch = store.authenticateKey(`Bearer ${rawKey}`, ['read:authorized'], 'claude');
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.error, 'SOURCE_APP_MISMATCH');

    seedKeyAndContext(store, {
      rawKey,
      revoked_at: '2026-11-12T10:00:00.000Z',
    });
    const revoked = store.authenticateKey(`Bearer ${rawKey}`, ['read:authorized']);
    assert.equal(revoked.ok, false);
    if (!revoked.ok) assert.equal(revoked.error, 'API_KEY_REVOKED');

    seedKeyAndContext(store, {
      rawKey,
      expires_at: '2020-01-01T00:00:00.000Z',
    });
    const expired = store.authenticateKey(`Bearer ${rawKey}`, ['read:authorized']);
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.error, 'API_KEY_EXPIRED');
  } finally {
    cleanup();
  }
});

test('[Unitário] FirestoreAiBridgeStore: exige escopos granulares e respeita auto_publish', () => {
  const { store, cleanup } = makeTempStore();
  try {
    const rawKey = seedKeyAndContext(store, {
      scopes: ['ingest:knowledge'],
      auto_publish: false,
    });

    const denied = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        external_id: 'dec-01',
        target_kind: 'decision',
        title: 'Decisão sem escopo',
        decision_made: 'Usar Firestore',
      },
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.error, 'INSUFFICIENT_SCOPE');
    }

    const allowed = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        external_id: 'know-01',
        target_kind: 'knowledge_note',
        title: 'Nota em quarentena',
        summary: 'Conteúdo aguardando revisão',
        category_code: '02',
        project_title: 'Personal Archive',
      },
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.statusCode, 201);
      assert.equal(allowed.item.origin_type, 'ai_generated');
      assert.equal(allowed.item.review_status, 'pending_review');
      assert.equal(allowed.item.category_id, 'cat_02');
      assert.equal(allowed.item.project_id, 'proj_archive');
    }
  } finally {
    cleanup();
  }
});

test('[Unitário] FirestoreAiBridgeStore: previne duplicações por Idempotency-Key, external_id e SHA-256, e permite update/upsert', () => {
  const { store, cleanup } = makeTempStore();
  try {
    const rawKey = seedKeyAndContext(store);

    const created = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      idempotencyKey: 'idem-conv-1',
      rawBody: {
        external_id: 'conv-chatgpt-100',
        target_kind: 'conversation',
        title: 'Planejamento do arquivo pessoal',
        summary: 'Definição das categorias e fluxo de ingestão.',
        category_name: 'Projetos e tecnologia',
        project_title: 'Personal Archive',
        messages: [
          { role: 'user', content: 'Como organizar meu arquivo?' },
          { role: 'assistant', content: 'Estruture por categorias, projetos e decisões.' },
        ],
      },
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.statusCode, 201);
    assert.equal(created.duplicate, false);
    assert.equal(created.item.review_status, 'approved');

    // Repetição com mesma Idempotency-Key -> duplicata sem criar novo item
    const dupIdem = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      idempotencyKey: 'idem-conv-1',
      rawBody: {
        external_id: 'conv-chatgpt-999',
        target_kind: 'conversation',
        title: 'Outro título',
        summary: 'Outro resumo',
      },
    });
    assert.equal(dupIdem.ok, true);
    if (dupIdem.ok) {
      assert.equal(dupIdem.duplicate, true);
      assert.equal(dupIdem.item.id, created.item.id);
    }

    // Repetição com create + mesmo payload/external_id -> duplicata
    const dupCreate = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        operation: 'create',
        external_id: 'conv-chatgpt-100',
        target_kind: 'conversation',
        title: 'Planejamento do arquivo pessoal (alterado)',
        summary: 'Novo resumo',
      },
    });
    assert.equal(dupCreate.ok, true);
    if (dupCreate.ok) {
      assert.equal(dupCreate.duplicate, true);
      assert.equal(dupCreate.updated, false);
    }

    // Upsert atualiza registro existente e marca para resincronização com Firestore
    store.acknowledgeSyncedItems({
      acks: [
        {
          id: created.item.id,
          promoted_resource_type: 'conversation',
          promoted_resource_id: 'conv_fs_100',
          review_status: 'approved',
          synced_at: '2026-11-12T12:00:00.000Z',
        },
      ],
    });
    assert.equal(store.getBridgeHealth().pendingSyncCount, 0);

    const upserted = store.ingestOrUpdate({
      authHeader: `Bearer ${rawKey}`,
      rawBody: {
        operation: 'upsert',
        external_id: 'conv-chatgpt-100',
        target_kind: 'conversation',
        title: 'Planejamento do arquivo pessoal v2',
        summary: 'Resumo atualizado com decisões.',
        category_code: '02',
      },
    });
    assert.equal(upserted.ok, true);
    if (upserted.ok) {
      assert.equal(upserted.updated, true);
      assert.equal(upserted.item.id, created.item.id);
      assert.equal(upserted.item.operation, 'update');
      assert.equal(upserted.item.synced_to_firestore_at, null);
    }
    assert.equal(store.getBridgeHealth().pendingSyncCount, 1);

    // PATCH por externalId
    const patched = store.updateByExternalId({
      authHeader: `Bearer ${rawKey}`,
      externalId: 'conv-chatgpt-100',
      rawBody: {
        summary: 'Resumo final revisado via PATCH.',
      },
    });
    assert.equal(patched.ok, true);
    if (patched.ok) {
      assert.equal(patched.updated, true);
      assert.equal(patched.item.title, 'Planejamento do arquivo pessoal v2');
    }
  } finally {
    cleanup();
  }
});

test('[Unitário] FirestoreAiBridgeStore: consulta contexto e registros autorizados excluindo itens restritos', () => {
  const { store, cleanup } = makeTempStore();
  try {
    const rawKey = seedKeyAndContext(store);

    const ctx = store.getAuthorizedContext(`Bearer ${rawKey}`);
    assert.equal(ctx.ok, true);
    if (ctx.ok) {
      // Categoria arquivada não aparece no contexto ativo
      assert.equal(ctx.context.categories.length, 1);
      assert.equal(ctx.context.categories[0].code, '02');
      assert.equal(ctx.context.projects.length, 1);
      // Registro restrito não é contado nem exposto
      assert.equal(ctx.context.counts.authorized_records, 1);
    }

    const queryAll = store.queryAuthorizedRecords(`Bearer ${rawKey}`, {});
    assert.equal(queryAll.ok, true);
    if (queryAll.ok) {
      assert.equal(queryAll.total, 1);
      assert.equal(queryAll.items[0].id, 'rec_public_note');
      assert.equal(queryAll.items.some((r) => r.privacy_level === 'restricted'), false);
    }

    const queryFiltered = store.queryAuthorizedRecords(`Bearer ${rawKey}`, {
      q: 'Firestore',
      category_code: '02',
      project_title: 'Personal Archive',
    });
    assert.equal(queryFiltered.ok, true);
    if (queryFiltered.ok) {
      assert.equal(queryFiltered.total, 1);
    }
  } finally {
    cleanup();
  }
});

test('[Unitário] buildAiIntegrationOpenApiSpec: gera esquema OpenAPI 3.1 completo com BearerAuth', () => {
  const spec = buildAiIntegrationOpenApiSpec('https://archive.example.com/');
  assert.equal(spec.openapi, '3.1.0');
  const paths = spec.paths as Record<string, unknown>;
  assert.ok(paths['/api/integrations/ai/context']);
  assert.ok(paths['/api/integrations/ai/records']);
  assert.ok(paths['/api/integrations/ai/ingest']);
  assert.ok(paths['/api/integrations/ai/records/{externalId}']);
});
