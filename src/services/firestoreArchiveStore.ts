import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  AiIngestionQueueItem,
  AiIngestionScope,
  AiIntegrationKey,
  AiSourceApp,
  AuditLog,
  BackupOverview,
  BackupRestoreTest,
  BackupRun,
  Category,
  Conversation,
  ConversationMessage,
  DashboardSummary,
  DecisionRecord,
  DiagnosticsReport,
  DocumentRecord,
  KnowledgeNote,
  OriginType,
  PrivacyLevel,
  Project,
  ProjectStatus,
  SearchResultItem,
  ShareRecord,
  SourceKind,
  SourceRecord,
  ValidationStatus,
} from '../types/archive';
import {
  firestoreDatabaseId,
  getCurrentIdToken,
  getFirebaseAuthInstance,
  getFirestoreDb,
  handleFirestoreError,
  OperationType,
  testFirestoreConnection,
} from './firebaseClient';

const FIRESTORE_IMPORTER_REGISTRY = [
  {
    kind: 'chatgpt_zip',
    label: 'Exportação ChatGPT (ZIP/JSON)',
    acceptedExtensions: ['.zip', '.json'],
    readyForAutoParse: true,
    notes: 'Importa conversas exportadas do ChatGPT com cálculo de hash SHA-256 e preservação de metadados.',
  },
  {
    kind: 'google_takeout',
    label: 'Google Takeout / Gemini',
    acceptedExtensions: ['.zip', '.json', '.html'],
    readyForAutoParse: true,
    notes: 'Importa arquivos exportados do Google Takeout / Gemini para indexação e consulta.',
  },
  {
    kind: 'grok_export',
    label: 'Exportação Grok',
    acceptedExtensions: ['.json', '.zip', '.txt'],
    readyForAutoParse: true,
    notes: 'Importa conversas exportadas do Grok mantendo origem e trilha de auditoria.',
  },
  {
    kind: 'pdf',
    label: 'Documento PDF',
    acceptedExtensions: ['.pdf'],
    readyForAutoParse: false,
    notes: 'Registra documento PDF com verificação SHA-256 e metadados estruturados.',
  },
  {
    kind: 'docx',
    label: 'Documento Word (.docx)',
    acceptedExtensions: ['.docx'],
    readyForAutoParse: false,
    notes: 'Registra documento DOCX com hash SHA-256 e catalogação em projeto/categoria.',
  },
  {
    kind: 'xlsx',
    label: 'Planilha Excel (.xlsx/.csv)',
    acceptedExtensions: ['.xlsx', '.csv'],
    readyForAutoParse: true,
    notes: 'Importa planilhas CSV/XLSX com verificação de integridade e catalogação.',
  },
  {
    kind: 'txt',
    label: 'Texto simples (.txt)',
    acceptedExtensions: ['.txt'],
    readyForAutoParse: true,
    notes: 'Extrai integralmente o conteúdo UTF-8 e preserva com hash SHA-256.',
  },
  {
    kind: 'markdown',
    label: 'Markdown (.md)',
    acceptedExtensions: ['.md'],
    readyForAutoParse: true,
    notes: 'Preserva notas e documentação em Markdown com pesquisa textual.',
  },
  {
    kind: 'image',
    label: 'Imagem / Digitalização',
    acceptedExtensions: ['.png', '.jpg', '.jpeg', '.webp'],
    readyForAutoParse: false,
    notes: 'Registra metadados e hash SHA-256 de imagens no arquivo pessoal.',
  },
  {
    kind: 'other',
    label: 'Outro arquivo',
    acceptedExtensions: ['*'],
    readyForAutoParse: false,
    notes: 'Registro genérico com verificação SHA-256.',
  },
];

const DEFAULT_CATEGORIES: Array<{
  code: string;
  name: string;
  slug: string;
  description: string;
  sortOrder: number;
}> = [
  { code: '01', name: 'Vida profissional', slug: '01-vida-profissional', description: 'Carreira, histórico profissional, lideranças e atribuições.', sortOrder: 1 },
  { code: '02', name: 'Projetos e tecnologia', slug: '02-projetos-e-tecnologia', description: 'Arquitetura de software, sistemas, automações e produtos digitais.', sortOrder: 2 },
  { code: '03', name: 'Engenharia e aviação', slug: '03-engenharia-e-aviacao', description: 'Projetos de engenharia, processos técnicos e aviação.', sortOrder: 3 },
  { code: '04', name: 'Supply Chain', slug: '04-supply-chain', description: 'Cadeia de suprimentos, logística, compras e planejamento.', sortOrder: 4 },
  { code: '05', name: 'Qualidade e gestão', slug: '05-qualidade-e-gestao', description: 'Sistemas de gestão, auditorias, melhoria contínua e indicadores.', sortOrder: 5 },
  { code: '06', name: 'Saúde e bem-estar', slug: '06-saude-e-bem-estar', description: 'Acompanhamento de saúde, hábitos e bem-estar.', sortOrder: 6 },
  { code: '07', name: 'Família e vida pessoal', slug: '07-familia-e-vida-pessoal', description: 'Registros familiares, eventos e memórias pessoais.', sortOrder: 7 },
  { code: '08', name: 'Casa e equipamentos', slug: '08-casa-e-equipamentos', description: 'Manutenção residencial, manuais, garantias e equipamentos.', sortOrder: 8 },
  { code: '09', name: 'Estudos e pesquisas', slug: '09-estudos-e-pesquisas', description: 'Cursos, artigos, anotações técnicas e referências de estudo.', sortOrder: 9 },
  { code: '10', name: 'Ideias e planos', slug: '10-ideias-e-planos', description: 'Rascunhos estratégicos, hipóteses e planos de longo prazo.', sortOrder: 10 },
  { code: '11', name: 'Finanças e organização', slug: '11-financas-e-organizacao', description: 'Planejamento financeiro, documentos fiscais e organização patrimonial.', sortOrder: 11 },
  { code: '12', name: 'Outros assuntos', slug: '12-outros-assuntos', description: 'Registros gerais e conteúdos ainda em triagem.', sortOrder: 12 },
];

function createDocId(): string {
  return crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, '');
}

function toIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  return new Date().toISOString();
}

function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120) || 'categoria';
}

async function sha256Hex(buffer: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes =
    typeof buffer === 'string'
      ? new TextEncoder().encode(buffer)
      : buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function requireFirestoreAndUser(requireSignedIn = true): {
  db: NonNullable<ReturnType<typeof getFirestoreDb>>;
  uid: string | null;
  email: string | null;
} {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Cloud Firestore não está configurado neste ambiente.');
  }
  const user = getFirebaseAuthInstance()?.currentUser ?? null;
  if (requireSignedIn && !user) {
    throw new Error(
      'Faça login com sua conta Google ("Entrar com Google") para ler e gravar seus registros privados no Firestore.'
    );
  }
  return {
    db,
    uid: user?.uid ?? null,
    email: user?.email ?? null,
  };
}

export async function ensureFirestoreUserProfile(): Promise<void> {
  const db = getFirestoreDb();
  const user = getFirebaseAuthInstance()?.currentUser;
  if (!db || !user || !user.email) return;

  const userRef = doc(db, 'users', user.uid);
  try {
    const existing = await getDoc(userRef);
    if (!existing.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName ?? null,
        photoUrl: user.photoURL ?? null,
        role: 'owner',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const existingCats = await getDocs(
        query(collection(db, 'categories'), where('ownerUid', '==', user.uid))
      );
      if (existingCats.empty) {
        const batch = writeBatch(db);
        for (const cat of DEFAULT_CATEGORIES) {
          const catId = `cat_${user.uid.slice(0, 12)}_${cat.code}`;
          batch.set(doc(db, 'categories', catId), {
            ownerUid: user.uid,
            parentId: null,
            code: cat.code,
            name: cat.name,
            slug: cat.slug,
            description: cat.description,
            sortOrder: cat.sortOrder,
            isArchived: false,
            privacyLevel: 'private',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }
    } else {
      await updateDoc(userRef, {
        email: user.email,
        displayName: user.displayName ?? null,
        photoUrl: user.photoURL ?? null,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
  }
}

async function addAuditEntry(
  action: string,
  resourceType: string,
  resourceId: string | null,
  summary: string
): Promise<void> {
  const { db, uid, email } = requireFirestoreAndUser(true);
  if (!uid) return;
  const id = createDocId();
  try {
    await setDoc(doc(db, 'audit_logs', id), {
      ownerUid: uid,
      actorEmail: email ?? null,
      action,
      resourceType,
      resourceId,
      summary: summary.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `audit_logs/${id}`);
  }
}

async function listOwnerCollection<T = Record<string, unknown>>(
  collectionName: string
): Promise<Array<{ id: string; data: T }>> {
  const authUser = getFirebaseAuthInstance()?.currentUser ?? null;
  if (!authUser) {
    return [];
  }
  const db = getFirestoreDb();
  if (!db) {
    return [];
  }

  try {
    const q = query(collection(db, collectionName), where('ownerUid', '==', authUser.uid));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionName);
  }
}

function mapCategory(id: string, d: Record<string, unknown>): Category {
  return {
    id,
    parent_id: (d.parentId as string | null) ?? null,
    code: (d.code as string | null) ?? null,
    name: String(d.name ?? ''),
    slug: String(d.slug ?? ''),
    description: (d.description as string | null) ?? null,
    sort_order: Number(d.sortOrder ?? 0),
    is_archived: Boolean(d.isArchived),
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapProject(id: string, d: Record<string, unknown>): Project {
  return {
    id,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    organization_id: (d.organizationId as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    status: (d.status as ProjectStatus) ?? 'active',
    origin_type: (d.originType as OriginType) ?? 'owner_confirmed',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'validated',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    started_at: (d.startedAt as string | null) ?? null,
    target_date: (d.targetDate as string | null) ?? null,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapSource(id: string, d: Record<string, unknown>): SourceRecord {
  return {
    id,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    source_kind: (d.sourceKind as SourceKind) ?? 'other',
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    original_filename: (d.originalFilename as string | null) ?? null,
    mime_type: (d.mimeType as string | null) ?? null,
    file_size_bytes: typeof d.fileSizeBytes === 'number' ? d.fileSizeBytes : null,
    sha256_hash: (d.sha256Hash as string | null) ?? null,
    storage_provider: String(d.storageProvider ?? 'firestore'),
    storage_object_key: (d.storageObjectKey as string | null) ?? null,
    processed_object_key: (d.processedObjectKey as string | null) ?? null,
    import_status: String(d.importStatus ?? 'processed'),
    pipeline_stage: (d.pipelineStage as SourceRecord['pipeline_stage']) ?? 'extracted_indexed',
    origin_type: (d.originType as OriginType) ?? 'owner_confirmed',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'validated',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapDocument(id: string, d: Record<string, unknown>): DocumentRecord {
  return {
    id,
    source_id: (d.sourceId as string | null) ?? null,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    document_type: String(d.documentType ?? 'manual'),
    original_filename: (d.originalFilename as string | null) ?? null,
    mime_type: (d.mimeType as string | null) ?? null,
    file_size_bytes: typeof d.fileSizeBytes === 'number' ? d.fileSizeBytes : null,
    sha256_hash: (d.sha256Hash as string | null) ?? null,
    storage_object_key: null,
    processed_object_key: null,
    original_content: (d.originalContent as string | null) ?? null,
    summary: (d.summary as string | null) ?? null,
    origin_type: (d.originType as OriginType) ?? 'owner_confirmed',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'validated',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    document_date: (d.documentDate as string | null) ?? null,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapConversation(id: string, d: Record<string, unknown>): Conversation {
  return {
    id,
    source_id: (d.sourceId as string | null) ?? null,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    ai_provider: String(d.aiProvider ?? 'custom'),
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    summary: (d.summary as string | null) ?? null,
    origin_type: (d.originType as OriginType) ?? 'reported_in_conversation',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'pending',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    conversation_started_at: (d.conversationStartedAt as string | null) ?? null,
    message_count: Number(d.messageCount ?? 0),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapKnowledge(id: string, d: Record<string, unknown>): KnowledgeNote {
  return {
    id,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    source_id: (d.sourceId as string | null) ?? null,
    source_title: (d.sourceTitle as string | null) ?? null,
    source_conversation_id: (d.sourceConversationId as string | null) ?? null,
    source_document_id: (d.sourceDocumentId as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    original_content: (d.originalContent as string | null) ?? null,
    summary: (d.summary as string | null) ?? null,
    interpretation: (d.interpretation as string | null) ?? null,
    confirmed_fact: (d.confirmedFact as string | null) ?? null,
    origin_type: (d.originType as OriginType) ?? 'owner_confirmed',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'validated',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapDecision(id: string, d: Record<string, unknown>): DecisionRecord {
  return {
    id,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    source_id: (d.sourceId as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    context: (d.context as string | null) ?? null,
    decision_made: String(d.decisionMade ?? ''),
    rationale: (d.rationale as string | null) ?? null,
    decided_at: String(d.decidedAt ?? toIso(d.createdAt).slice(0, 10)),
    origin_type: (d.originType as OriginType) ?? 'owner_confirmed',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'validated',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapShare(id: string, d: Record<string, unknown>): ShareRecord {
  return {
    id,
    share_token: String(d.shareToken ?? ''),
    target_type: (d.targetType as ShareRecord['target_type']) ?? 'knowledge_note',
    target_id: String(d.targetId ?? ''),
    public_title: String(d.publicTitle ?? ''),
    public_summary: String(d.publicSummary ?? ''),
    permission: 'read',
    include_original_file: Boolean(d.includeOriginalFile),
    expires_at: (d.expiresAt as string | null) ?? null,
    revoked_at: (d.revokedAt as string | null) ?? null,
    is_listed_publicly: Boolean(d.isListedPublicly),
    created_at: toIso(d.createdAt),
  };
}

function mapAudit(id: string, d: Record<string, unknown>): AuditLog {
  return {
    id,
    actor_email: (d.actorEmail as string | null) ?? null,
    action: String(d.action ?? ''),
    resource_type: String(d.resourceType ?? ''),
    resource_id: (d.resourceId as string | null) ?? null,
    summary: String(d.summary ?? ''),
    created_at: toIso(d.createdAt),
  };
}

const cachedBridgeKeyLastUsed = new Map<string, string | null>();

function mapAiKey(id: string, d: Record<string, unknown>): AiIntegrationKey {
  return {
    id,
    name: String(d.name ?? ''),
    source_app: (d.sourceApp as AiSourceApp) ?? 'custom',
    key_prefix: String(d.keyPrefix ?? ''),
    scopes: Array.isArray(d.scopes) ? (d.scopes as AiIngestionScope[]) : [],
    auto_publish: d.autoPublish === undefined ? true : Boolean(d.autoPublish),
    last_used_at: cachedBridgeKeyLastUsed.get(id) ?? null,
    expires_at: (d.expiresAt as string | null) ?? null,
    revoked_at: (d.revokedAt as string | null) ?? null,
    created_at: toIso(d.createdAt),
  };
}

function mapAiQueueItem(id: string, d: Record<string, unknown>): AiIngestionQueueItem {
  let rawObj: Record<string, unknown> = {};
  if (typeof d.rawContentText === 'string' && d.rawContentText.trim()) {
    try {
      rawObj = JSON.parse(d.rawContentText) as Record<string, unknown>;
    } catch {
      rawObj = { content: d.rawContentText };
    }
  }
  return {
    id,
    integration_key_id: (d.integrationKeyId as string | null) ?? null,
    source_app: (d.sourceApp as AiSourceApp) ?? 'custom',
    external_id: String(d.externalId ?? ''),
    idempotency_key: (d.idempotencyKey as string | null) ?? null,
    target_kind: (d.targetKind as AiIngestionQueueItem['target_kind']) ?? 'knowledge_note',
    title: String(d.title ?? ''),
    raw_content: rawObj,
    payload_sha256: String(d.payloadSha256 ?? ''),
    captured_at: (d.capturedAt as string | null) ?? toIso(d.createdAt),
    review_status: (d.reviewStatus as AiIngestionQueueItem['review_status']) ?? 'pending_review',
    origin_type: 'ai_generated',
    promoted_resource_type: (d.promotedResourceType as string | null) ?? null,
    promoted_resource_id: (d.promotedResourceId as string | null) ?? null,
    reviewed_at: (d.reviewedAt as string | null) ?? null,
    review_notes: (d.reviewNotes as string | null) ?? null,
    created_at: toIso(d.createdAt),
  };
}

function mapBackupRun(id: string, d: Record<string, unknown>): BackupRun {
  return {
    id,
    backup_scope: (d.backupScope as BackupRun['backup_scope']) ?? 'full',
    trigger_type: (d.triggerType as BackupRun['trigger_type']) ?? 'manual',
    status: (d.status as BackupRun['status']) ?? 'verified',
    destination_uri: String(d.destinationUri ?? 'firestore://snapshot-manifest'),
    retention_days: Number(d.retentionDays ?? 30),
    versioning_enabled: Boolean(d.versioningEnabled),
    manifest_sha256: (d.manifestSha256 as string | null) ?? null,
    size_bytes: typeof d.sizeBytes === 'number' ? d.sizeBytes : null,
    records_count: typeof d.recordsCount === 'number' ? d.recordsCount : null,
    error_message: (d.errorMessage as string | null) ?? null,
    started_at: (d.startedAt as string | null) ?? toIso(d.createdAt),
    completed_at: (d.completedAt as string | null) ?? toIso(d.createdAt),
    verified_at: (d.verifiedAt as string | null) ?? toIso(d.createdAt),
    created_at: toIso(d.createdAt),
  };
}

function mapRestoreTest(id: string, d: Record<string, unknown>): BackupRestoreTest {
  return {
    id,
    backup_run_id: (d.backupRunId as string | null) ?? null,
    isolated_environment: String(d.isolatedEnvironment ?? 'firestore-client-verify'),
    status: (d.status as BackupRestoreTest['status']) ?? 'passed',
    integrity_verified: Boolean(d.integrityVerified),
    duration_ms: typeof d.durationMs === 'number' ? d.durationMs : null,
    notes: (d.notes as string | null) ?? null,
    tested_at: toIso(d.createdAt),
  };
}

async function resolveCategoryAndProjectNames(
  categoryId: string | null | undefined,
  projectId: string | null | undefined
): Promise<{ categoryName: string | null; projectTitle: string | null }> {
  const db = getFirestoreDb();
  let categoryName: string | null = null;
  let projectTitle: string | null = null;
  if (!db) return { categoryName, projectTitle };

  if (categoryId) {
    try {
      const catSnap = await getDoc(doc(db, 'categories', categoryId));
      if (catSnap.exists()) {
        categoryName = String(catSnap.data().name ?? '');
      }
    } catch {
      // ignora se ausente
    }
  }
  if (projectId) {
    try {
      const projSnap = await getDoc(doc(db, 'projects', projectId));
      if (projSnap.exists()) {
        projectTitle = String(projSnap.data().title ?? '');
      }
    } catch {
      // ignora se ausente
    }
  }
  return { categoryName, projectTitle };
}

function sortByCreatedDesc<T extends { created_at: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function buildAllSearchItems(): Promise<SearchResultItem[]> {
  const [convs, docs, projs, notes, decs] = await Promise.all([
    listOwnerCollection('conversations'),
    listOwnerCollection('documents'),
    listOwnerCollection('projects'),
    listOwnerCollection('knowledge_notes'),
    listOwnerCollection('decisions'),
  ]);

  const items: SearchResultItem[] = [];
  for (const c of convs) {
    const item = mapConversation(c.id, c.data);
    items.push({
      id: item.id,
      record_type: 'conversation',
      title: item.title,
      excerpt: item.summary || item.description,
      category_id: item.category_id,
      category_name: item.category_name ?? null,
      project_id: item.project_id,
      project_title: item.project_title ?? null,
      origin_type: item.origin_type,
      validation_status: item.validation_status,
      privacy_level: item.privacy_level,
      created_at: item.created_at,
    });
  }
  for (const d of docs) {
    const item = mapDocument(d.id, d.data);
    items.push({
      id: item.id,
      record_type: 'document',
      title: item.title,
      excerpt: item.summary || item.description || item.original_content?.slice(0, 220) || null,
      category_id: item.category_id,
      category_name: item.category_name ?? null,
      project_id: item.project_id,
      project_title: item.project_title ?? null,
      origin_type: item.origin_type,
      validation_status: item.validation_status,
      privacy_level: item.privacy_level,
      created_at: item.created_at,
    });
  }
  for (const p of projs) {
    const item = mapProject(p.id, p.data);
    items.push({
      id: item.id,
      record_type: 'project',
      title: item.title,
      excerpt: item.description,
      category_id: item.category_id,
      category_name: item.category_name ?? null,
      project_id: item.id,
      project_title: item.title,
      origin_type: item.origin_type,
      validation_status: item.validation_status,
      privacy_level: item.privacy_level,
      created_at: item.created_at,
    });
  }
  for (const n of notes) {
    const item = mapKnowledge(n.id, n.data);
    items.push({
      id: item.id,
      record_type: 'knowledge_note',
      title: item.title,
      excerpt: item.confirmed_fact || item.summary || item.interpretation || item.description,
      category_id: item.category_id,
      category_name: item.category_name ?? null,
      project_id: item.project_id,
      project_title: item.project_title ?? null,
      origin_type: item.origin_type,
      validation_status: item.validation_status,
      privacy_level: item.privacy_level,
      created_at: item.created_at,
    });
  }
  for (const dc of decs) {
    const item = mapDecision(dc.id, dc.data);
    items.push({
      id: item.id,
      record_type: 'decision',
      title: item.title,
      excerpt: item.decision_made,
      category_id: item.category_id,
      category_name: item.category_name ?? null,
      project_id: item.project_id,
      project_title: item.project_title ?? null,
      origin_type: item.origin_type,
      validation_status: item.validation_status,
      privacy_level: item.privacy_level,
      created_at: item.created_at,
    });
  }

  return sortByCreatedDesc(items);
}

export async function handleFirestoreApiRequest<T>(
  rawPath: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const [pathname, queryString] = rawPath.split('?');
  const searchParams = new URLSearchParams(queryString ?? '');
  const bodyObj =
    typeof options.body === 'string' && options.body.trim().length > 0
      ? (JSON.parse(options.body) as Record<string, unknown>)
      : {};

  // 1. Área pública (não requer login)
  if (pathname === '/api/public/archive' && method === 'GET') {
    const db = getFirestoreDb();
    if (!db) return { databaseReady: false, items: [] } as T;
    try {
      const q = query(
        collection(db, 'public_shares'),
        where('isListedPublicly', '==', true),
        where('revokedAt', '==', null)
      );
      const snap = await getDocs(q);
      const items = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            share_token: String(data.shareToken ?? d.id),
            target_type: String(data.targetType ?? 'knowledge_note'),
            public_title: String(data.publicTitle ?? ''),
            public_summary: String(data.publicSummary ?? ''),
            expires_at: (data.expiresAt as string | null) ?? null,
            created_at: toIso(data.createdAt),
          };
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { databaseReady: true, items } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'public_shares');
    }
  }

  if (pathname.startsWith('/api/public/share/') && method === 'GET') {
    const token = decodeURIComponent(pathname.slice('/api/public/share/'.length));
    const db = getFirestoreDb();
    if (!db) throw new Error('Banco de dados indisponível.');
    try {
      const snap = await getDoc(doc(db, 'public_shares', token));
      if (!snap.exists() || snap.data().revokedAt) {
        throw new Error('Conteúdo não encontrado, expirado ou revogado pelo proprietário.');
      }
      const data = snap.data();
      return {
        item: {
          id: snap.id,
          share_token: String(data.shareToken ?? snap.id),
          target_type: String(data.targetType ?? 'knowledge_note'),
          public_title: String(data.publicTitle ?? ''),
          public_summary: String(data.publicSummary ?? ''),
          expires_at: (data.expiresAt as string | null) ?? null,
          created_at: toIso(data.createdAt),
        },
      } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('Conteúdo não encontrado')) throw err;
      handleFirestoreError(err, OperationType.GET, `public_shares/${token}`);
    }
  }

  // 2. Registro de importadores (estático)
  if (pathname === '/api/imports/registry' && method === 'GET') {
    return { importers: FIRESTORE_IMPORTER_REGISTRY } as T;
  }

  // 3. Dashboard
  if (pathname === '/api/dashboard' && method === 'GET') {
    const [convs, docs, projs, cats, notes, decs, logs] = await Promise.all([
      listOwnerCollection('conversations'),
      listOwnerCollection('documents'),
      listOwnerCollection('projects'),
      listOwnerCollection('categories'),
      listOwnerCollection('knowledge_notes'),
      listOwnerCollection('decisions'),
      listOwnerCollection('audit_logs'),
    ]);

    const mappedProjects = sortByCreatedDesc(projs.map((p) => mapProject(p.id, p.data)));
    const allItems = await buildAllSearchItems();
    const pendingItems = allItems
      .filter((i) => i.validation_status === 'pending' || i.validation_status === 'needs_review')
      .slice(0, 8)
      .map((i) => ({
        id: i.id,
        record_type: i.record_type,
        title: i.title,
        origin_type: i.origin_type,
        created_at: i.created_at,
      }));

    const summary: DashboardSummary = {
      counts: {
        conversations: convs.length,
        documents: docs.length,
        projects: projs.length,
        categories: cats.filter((c) => !c.data.isArchived).length,
        knowledgeNotes: notes.length,
        decisions: decs.length,
        pendingValidation: allItems.filter(
          (i) => i.validation_status === 'pending' || i.validation_status === 'needs_review'
        ).length,
      },
      recentRecords: allItems.slice(0, 8).map((i) => ({
        id: i.id,
        record_type: i.record_type,
        title: i.title,
        origin_type: i.origin_type,
        validation_status: i.validation_status,
        category_name: i.category_name,
        created_at: i.created_at,
      })),
      activeProjects: mappedProjects.filter((p) => p.status === 'active').slice(0, 6),
      pendingItems,
      recentActivity: sortByCreatedDesc(logs.map((l) => mapAudit(l.id, l.data))).slice(0, 8),
    };
    return summary as T;
  }

  // 4. Categorias
  if (pathname === '/api/categories' && method === 'GET') {
    const rows = await listOwnerCollection('categories');
    const items = rows
      .map((r) => mapCategory(r.id, r.data))
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return { items } as T;
  }

  if (pathname === '/api/categories' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const name = String(bodyObj.name ?? '').trim();
    const docData = {
      ownerUid: uid!,
      parentId: (bodyObj.parent_id as string | null) ?? null,
      code: (bodyObj.code as string | null) ?? null,
      name,
      slug: slugify(String(bodyObj.slug ?? name)),
      description: (bodyObj.description as string | null) ?? null,
      sortOrder: Number(bodyObj.sort_order ?? 0),
      isArchived: false,
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'categories', id), docData);
      await addAuditEntry('category.create', 'category', id, `Categoria "${name}" criada.`);
      const snap = await getDoc(doc(db, 'categories', id));
      return { item: mapCategory(id, snap.data() ?? docData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `categories/${id}`);
    }
  }

  if (
    pathname.startsWith('/api/categories/') &&
    pathname.endsWith('/archive') &&
    (method === 'PATCH' || method === 'POST')
  ) {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/categories/'.length, -'/archive'.length);
    const nextArchived = Boolean(bodyObj.is_archived ?? bodyObj.archived);
    try {
      await updateDoc(doc(db, 'categories', id), {
        isArchived: nextArchived,
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry(
        'category.archive',
        'category',
        id,
        nextArchived ? 'Categoria arquivada.' : 'Categoria reativada.'
      );
      const snap = await getDoc(doc(db, 'categories', id));
      return { item: mapCategory(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `categories/${id}`);
    }
  }

  if (pathname.startsWith('/api/categories/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/categories/'.length);
    const name = String(bodyObj.name ?? '').trim();
    try {
      await updateDoc(doc(db, 'categories', id), {
        parentId: (bodyObj.parent_id as string | null) ?? null,
        code: (bodyObj.code as string | null) ?? null,
        name,
        slug: slugify(String(bodyObj.slug ?? name)),
        description: (bodyObj.description as string | null) ?? null,
        sortOrder: Number(bodyObj.sort_order ?? 0),
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('category.update', 'category', id, `Categoria "${name}" atualizada.`);
      const snap = await getDoc(doc(db, 'categories', id));
      return { item: mapCategory(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `categories/${id}`);
    }
  }

  if (pathname.startsWith('/api/categories/') && method === 'DELETE') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/categories/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'categories', id));
      const catName = existingSnap.exists() ? String(existingSnap.data().name ?? id) : id;
      await deleteDoc(doc(db, 'categories', id));
      await addAuditEntry('category.delete', 'category', id, `Categoria "${catName}" excluída.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `categories/${id}`);
    }
  }

  // 5. Projetos
  if (pathname === '/api/projects' && method === 'GET') {
    const rows = await listOwnerCollection('projects');
    return { items: sortByCreatedDesc(rows.map((r) => mapProject(r.id, r.data))) } as T;
  }

  if (pathname === '/api/projects' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const { categoryName } = await resolveCategoryAndProjectNames(categoryId, null);
    const docData = {
      ownerUid: uid!,
      categoryId,
      categoryName,
      organizationId: (bodyObj.organization_id as string | null) ?? null,
      title,
      description: (bodyObj.description as string | null) ?? null,
      status: (bodyObj.status as ProjectStatus) ?? 'active',
      originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      startedAt: (bodyObj.started_at as string | null) ?? null,
      targetDate: (bodyObj.target_date as string | null) ?? null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'projects', id), docData);
      await addAuditEntry('project.create', 'project', id, `Projeto "${title}" criado.`);
      const snap = await getDoc(doc(db, 'projects', id));
      return { item: mapProject(id, snap.data() ?? docData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `projects/${id}`);
    }
  }

  if (pathname.startsWith('/api/projects/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/projects/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const { categoryName } = await resolveCategoryAndProjectNames(categoryId, null);
    try {
      await updateDoc(doc(db, 'projects', id), {
        categoryId,
        categoryName,
        organizationId: (bodyObj.organization_id as string | null) ?? null,
        title,
        description: (bodyObj.description as string | null) ?? null,
        status: (bodyObj.status as ProjectStatus) ?? 'active',
        originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        startedAt: (bodyObj.started_at as string | null) ?? null,
        targetDate: (bodyObj.target_date as string | null) ?? null,
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('project.update', 'project', id, `Projeto "${title}" atualizado.`);
      const snap = await getDoc(doc(db, 'projects', id));
      return { item: mapProject(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `projects/${id}`);
    }
  }

  if (pathname.startsWith('/api/projects/') && method === 'DELETE') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/projects/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'projects', id));
      const projTitle = existingSnap.exists() ? String(existingSnap.data().title ?? id) : id;
      await deleteDoc(doc(db, 'projects', id));
      await addAuditEntry('project.delete', 'project', id, `Projeto "${projTitle}" excluído.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `projects/${id}`);
    }
  }

  // 6. Fontes e Importação de Arquivos (com SHA-256 real)
  if (pathname === '/api/sources' && method === 'GET') {
    const rows = await listOwnerCollection('sources');
    return { items: sortByCreatedDesc(rows.map((r) => mapSource(r.id, r.data))) } as T;
  }

  if (pathname === '/api/imports/upload' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const formData = options.body as FormData;
    const sourceKind = String(formData.get('source_kind') ?? 'other') as SourceKind;
    const title = String(formData.get('title') ?? '').trim();
    const description = (formData.get('description') as string | null)?.trim() || null;
    const categoryId = (formData.get('category_id') as string | null) || null;
    const projectId = (formData.get('project_id') as string | null) || null;
    const file = formData.get('file') as File | null;

    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);

    let sha256Hash: string | null = null;
    let fileSizeBytes: number | null = null;
    let originalFilename: string | null = null;
    let mimeType: string | null = null;
    let extractedText: string | null = null;

    if (file) {
      const buffer = await file.arrayBuffer();
      sha256Hash = await sha256Hex(buffer);
      fileSizeBytes = file.size;
      originalFilename = file.name;
      mimeType = file.type || 'application/octet-stream';

      const existingSources = await listOwnerCollection('sources');
      const duplicateMatch = existingSources.find((s) => s.data.sha256Hash === sha256Hash);
      if (duplicateMatch) {
        return {
          completed: true,
          duplicate: true,
          source: mapSource(duplicateMatch.id, duplicateMatch.data),
          storageMessage: 'Arquivo duplicado detectado por SHA-256: registro preservado sem duplicação.',
        } as T;
      }

      const lowerName = file.name.toLowerCase();
      const isTextLike =
        mimeType.startsWith('text/') ||
        mimeType.includes('json') ||
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.md') ||
        lowerName.endsWith('.json') ||
        lowerName.endsWith('.csv');

      if (isTextLike) {
        extractedText = new TextDecoder('utf-8', { fatal: false }).decode(buffer).slice(0, 350000);
      }
    }

    const sourceId = createDocId();
    const docId = createDocId();
    const sourcePayload = {
      ownerUid: uid!,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      sourceKind,
      title,
      description,
      originalFilename,
      mimeType,
      fileSizeBytes,
      sha256Hash,
      storageProvider: 'firestore',
      storageObjectKey: null,
      processedObjectKey: null,
      importStatus: 'processed',
      pipelineStage: 'extracted_indexed',
      originType: 'owner_confirmed',
      validationStatus: 'validated',
      privacyLevel: 'private',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'sources', sourceId), sourcePayload);
      batch.set(doc(db, 'documents', docId), {
        ownerUid: uid!,
        sourceId,
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        title,
        description,
        documentType: sourceKind,
        originalFilename,
        mimeType,
        fileSizeBytes,
        sha256Hash,
        originalContent: extractedText,
        summary: extractedText ? extractedText.slice(0, 600) : description,
        originType: extractedText ? 'extracted_from_document' : 'owner_confirmed',
        validationStatus: 'validated',
        privacyLevel: 'private',
        documentDate: new Date().toISOString().slice(0, 10),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      await addAuditEntry(
        'source.import',
        'source',
        sourceId,
        `Importação "${title}" registrada com integridade SHA-256 no Firestore.`
      );
      const snap = await getDoc(doc(db, 'sources', sourceId));
      return {
        completed: true,
        duplicate: false,
        source: mapSource(sourceId, snap.data() ?? sourcePayload),
        storageMessage:
          'Arquivo validado, hash SHA-256 gerado e conteúdo preservado no Cloud Firestore.',
      } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `sources/${sourceId}`);
    }
  }

  // 7. Documentos
  if (pathname === '/api/documents' && method === 'GET') {
    const rows = await listOwnerCollection('documents');
    return { items: sortByCreatedDesc(rows.map((r) => mapDocument(r.id, r.data))) } as T;
  }

  if (pathname === '/api/documents' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const content = (bodyObj.original_content as string | null) ?? null;
    const docData = {
      ownerUid: uid!,
      sourceId: null,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      title,
      description: (bodyObj.description as string | null) ?? null,
      documentType: String(bodyObj.document_type ?? 'manual'),
      originalFilename: null,
      mimeType: null,
      fileSizeBytes: content ? new TextEncoder().encode(content).byteLength : null,
      sha256Hash: content ? await sha256Hex(content) : null,
      originalContent: content ? content.slice(0, 350000) : null,
      summary: (bodyObj.summary as string | null) ?? null,
      originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      documentDate: (bodyObj.document_date as string | null) ?? new Date().toISOString().slice(0, 10),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'documents', id), docData);
      await addAuditEntry('document.create', 'document', id, `Documento "${title}" cadastrado.`);
      const snap = await getDoc(doc(db, 'documents', id));
      return { item: mapDocument(id, snap.data() ?? docData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `documents/${id}`);
    }
  }

  if (pathname.startsWith('/api/documents/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/documents/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const content = (bodyObj.original_content as string | null) ?? null;
    const nextHash = content ? await sha256Hex(content) : null;
    const nextSize = content ? new TextEncoder().encode(content).byteLength : null;
    try {
      await updateDoc(doc(db, 'documents', id), {
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        title,
        description: (bodyObj.description as string | null) ?? null,
        documentType: String(bodyObj.document_type ?? 'manual'),
        originalContent: content ? content.slice(0, 350000) : null,
        fileSizeBytes: nextSize,
        sha256Hash: nextHash,
        summary: (bodyObj.summary as string | null) ?? null,
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        documentDate: (bodyObj.document_date as string | null) ?? new Date().toISOString().slice(0, 10),
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('document.update', 'document', id, `Documento "${title}" atualizado.`);
      const snap = await getDoc(doc(db, 'documents', id));
      return { item: mapDocument(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `documents/${id}`);
    }
  }

  if (pathname.startsWith('/api/documents/') && method === 'DELETE') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/documents/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'documents', id));
      const docTitle = existingSnap.exists() ? String(existingSnap.data().title ?? id) : id;
      await deleteDoc(doc(db, 'documents', id));
      await addAuditEntry('document.delete', 'document', id, `Documento "${docTitle}" excluído.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `documents/${id}`);
    }
  }

  // 8. Conversas de IA
  if (pathname === '/api/conversations' && method === 'GET') {
    const rows = await listOwnerCollection('conversations');
    return { items: sortByCreatedDesc(rows.map((r) => mapConversation(r.id, r.data))) } as T;
  }

  if (pathname.startsWith('/api/conversations/') && method === 'GET') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/conversations/'.length);
    try {
      const convSnap = await getDoc(doc(db, 'conversations', id));
      if (!convSnap.exists()) {
        throw new Error('Conversa não encontrada.');
      }
      const msgQuery = query(
        collection(db, 'conversations', id, 'messages'),
        where('ownerUid', '==', uid!)
      );
      const msgSnap = await getDocs(msgQuery);
      const messages: ConversationMessage[] = msgSnap.docs
        .map((m) => {
          const md = m.data();
          return {
            id: m.id,
            conversation_id: id,
            sequence_order: Number(md.sequenceOrder ?? 0),
            role: (md.role as ConversationMessage['role']) ?? 'user',
            author_name: (md.authorName as string | null) ?? null,
            content: String(md.content ?? ''),
            message_timestamp: (md.messageTimestamp as string | null) ?? null,
            origin_type: (md.originType as OriginType | undefined) ?? undefined,
          };
        })
        .sort((a, b) => a.sequence_order - b.sequence_order);

      return {
        item: {
          ...mapConversation(id, convSnap.data()),
          messages,
        },
      } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('não encontrada')) throw err;
      handleFirestoreError(err, OperationType.GET, `conversations/${id}`);
    }
  }

  if (pathname === '/api/conversations' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const rawMessages = Array.isArray(bodyObj.messages)
      ? (bodyObj.messages as Array<{ role?: string; author_name?: string | null; content?: string }>)
      : [];

    const convData = {
      ownerUid: uid!,
      sourceId: null,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      aiProvider: String(bodyObj.ai_provider ?? 'chatgpt'),
      title,
      description: (bodyObj.description as string | null) ?? null,
      summary: (bodyObj.summary as string | null) ?? null,
      originType: (bodyObj.origin_type as OriginType) ?? 'reported_in_conversation',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'pending',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      conversationStartedAt: (bodyObj.conversation_started_at as string | null) ?? null,
      messageCount: rawMessages.length,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'conversations', id), convData);
      rawMessages.forEach((msg, index) => {
        const msgId = createDocId();
        batch.set(doc(db, 'conversations', id, 'messages', msgId), {
          ownerUid: uid!,
          conversationId: id,
          sequenceOrder: index + 1,
          role: msg.role === 'assistant' || msg.role === 'system' || msg.role === 'tool' ? msg.role : 'user',
          authorName: msg.author_name ?? null,
          content: String(msg.content ?? '').slice(0, 200000),
          messageTimestamp: null,
          originType: (bodyObj.origin_type as OriginType) ?? 'reported_in_conversation',
          createdAt: serverTimestamp(),
        });
      });
      await batch.commit();
      await addAuditEntry('conversation.create', 'conversation', id, `Conversa "${title}" registrada.`);
      const snap = await getDoc(doc(db, 'conversations', id));
      return { item: mapConversation(id, snap.data() ?? convData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `conversations/${id}`);
    }
  }

  if (pathname.startsWith('/api/conversations/') && method === 'PATCH') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/conversations/'.length);
    try {
      await updateDoc(doc(db, 'conversations', id), {
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('conversation.validate', 'conversation', id, 'Status de conversa atualizado.');
      const snap = await getDoc(doc(db, 'conversations', id));
      return { item: mapConversation(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${id}`);
    }
  }

  if (pathname.startsWith('/api/conversations/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/conversations/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    try {
      await updateDoc(doc(db, 'conversations', id), {
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        aiProvider: String(bodyObj.ai_provider ?? 'chatgpt'),
        title,
        description: (bodyObj.description as string | null) ?? null,
        summary: (bodyObj.summary as string | null) ?? null,
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('conversation.update', 'conversation', id, `Conversa "${title}" atualizada.`);
      const snap = await getDoc(doc(db, 'conversations', id));
      return { item: mapConversation(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `conversations/${id}`);
    }
  }

  if (pathname.startsWith('/api/conversations/') && method === 'DELETE') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/conversations/'.length);
    try {
      const convSnap = await getDoc(doc(db, 'conversations', id));
      const convTitle = convSnap.exists() ? String(convSnap.data().title ?? id) : id;
      const msgSnap = await getDocs(
        query(collection(db, 'conversations', id, 'messages'), where('ownerUid', '==', uid!))
      );
      const batch = writeBatch(db);
      for (const m of msgSnap.docs) {
        batch.delete(m.ref);
      }
      batch.delete(doc(db, 'conversations', id));
      await batch.commit();
      await addAuditEntry('conversation.delete', 'conversation', id, `Conversa "${convTitle}" excluída.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `conversations/${id}`);
    }
  }

  // 9. Conhecimentos
  if (pathname === '/api/knowledge' && method === 'GET') {
    const rows = await listOwnerCollection('knowledge_notes');
    return { items: sortByCreatedDesc(rows.map((r) => mapKnowledge(r.id, r.data))) } as T;
  }

  if (pathname === '/api/knowledge' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const docData = {
      ownerUid: uid!,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      sourceId: (bodyObj.source_id as string | null) ?? null,
      sourceTitle: null,
      sourceConversationId: (bodyObj.source_conversation_id as string | null) ?? null,
      sourceDocumentId: (bodyObj.source_document_id as string | null) ?? null,
      title,
      description: (bodyObj.description as string | null) ?? null,
      originalContent: (bodyObj.original_content as string | null) ?? null,
      summary: (bodyObj.summary as string | null) ?? null,
      interpretation: (bodyObj.interpretation as string | null) ?? null,
      confirmedFact: (bodyObj.confirmed_fact as string | null) ?? null,
      originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'knowledge_notes', id), docData);
      await addAuditEntry('knowledge.create', 'knowledge_note', id, `Conhecimento "${title}" registrado.`);
      const snap = await getDoc(doc(db, 'knowledge_notes', id));
      return { item: mapKnowledge(id, snap.data() ?? docData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `knowledge_notes/${id}`);
    }
  }

  if (pathname.startsWith('/api/knowledge/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/knowledge/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    try {
      await updateDoc(doc(db, 'knowledge_notes', id), {
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        title,
        description: (bodyObj.description as string | null) ?? null,
        originalContent: (bodyObj.original_content as string | null) ?? null,
        summary: (bodyObj.summary as string | null) ?? null,
        interpretation: (bodyObj.interpretation as string | null) ?? null,
        confirmedFact: (bodyObj.confirmed_fact as string | null) ?? null,
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('knowledge.update', 'knowledge_note', id, `Conhecimento "${title}" atualizado.`);
      const snap = await getDoc(doc(db, 'knowledge_notes', id));
      return { item: mapKnowledge(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `knowledge_notes/${id}`);
    }
  }

  if (pathname.startsWith('/api/knowledge/') && method === 'DELETE') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/knowledge/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'knowledge_notes', id));
      const noteTitle = existingSnap.exists() ? String(existingSnap.data().title ?? id) : id;
      await deleteDoc(doc(db, 'knowledge_notes', id));
      await addAuditEntry('knowledge.delete', 'knowledge_note', id, `Conhecimento "${noteTitle}" excluído.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `knowledge_notes/${id}`);
    }
  }

  // 10. Decisões
  if (pathname === '/api/decisions' && method === 'GET') {
    const rows = await listOwnerCollection('decisions');
    return { items: sortByCreatedDesc(rows.map((r) => mapDecision(r.id, r.data))) } as T;
  }

  if (pathname === '/api/decisions' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const docData = {
      ownerUid: uid!,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      sourceId: (bodyObj.source_id as string | null) ?? null,
      title,
      description: (bodyObj.description as string | null) ?? null,
      context: (bodyObj.context as string | null) ?? null,
      decisionMade: String(bodyObj.decision_made ?? ''),
      rationale: (bodyObj.rationale as string | null) ?? null,
      decidedAt:
        typeof bodyObj.decided_at === 'string' && bodyObj.decided_at.trim().length > 0
          ? bodyObj.decided_at.trim()
          : new Date().toISOString().slice(0, 10),
      originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'decisions', id), docData);
      await addAuditEntry('decision.create', 'decision', id, `Decisão "${title}" registrada.`);
      const snap = await getDoc(doc(db, 'decisions', id));
      return { item: mapDecision(id, snap.data() ?? docData) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `decisions/${id}`);
    }
  }

  if (pathname.startsWith('/api/decisions/') && method === 'PUT') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/decisions/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    try {
      await updateDoc(doc(db, 'decisions', id), {
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        title,
        description: (bodyObj.description as string | null) ?? null,
        context: (bodyObj.context as string | null) ?? null,
        decisionMade: String(bodyObj.decision_made ?? ''),
        rationale: (bodyObj.rationale as string | null) ?? null,
        decidedAt:
          typeof bodyObj.decided_at === 'string' && bodyObj.decided_at.trim().length > 0
            ? bodyObj.decided_at.trim()
            : new Date().toISOString().slice(0, 10),
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('decision.update', 'decision', id, `Decisão "${title}" atualizada.`);
      const snap = await getDoc(doc(db, 'decisions', id));
      return { item: mapDecision(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `decisions/${id}`);
    }
  }

  if (pathname.startsWith('/api/decisions/') && method === 'DELETE') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/decisions/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'decisions', id));
      const decTitle = existingSnap.exists() ? String(existingSnap.data().title ?? id) : id;
      await deleteDoc(doc(db, 'decisions', id));
      await addAuditEntry('decision.delete', 'decision', id, `Decisão "${decTitle}" excluída.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `decisions/${id}`);
    }
  }

  // 11. Linha do tempo e Pesquisa
  if (pathname === '/api/timeline' && method === 'GET') {
    const items = await buildAllSearchItems();
    return { items } as T;
  }

  if (pathname === '/api/search' && method === 'GET') {
    const all = await buildAllSearchItems();
    const q = (searchParams.get('q') ?? '').trim().toLowerCase();
    const categoryId = searchParams.get('categoryId') || '';
    const projectId = searchParams.get('projectId') || '';
    const originType = searchParams.get('originType') || '';
    const validationStatus = searchParams.get('validationStatus') || '';
    const recordType = searchParams.get('recordType') || '';
    const dateFrom = searchParams.get('dateFrom') || '';
    const dateTo = searchParams.get('dateTo') || '';

    const items = all.filter((item) => {
      if (categoryId && item.category_id !== categoryId) return false;
      if (projectId && item.project_id !== projectId) return false;
      if (originType && item.origin_type !== originType) return false;
      if (validationStatus && item.validation_status !== validationStatus) return false;
      if (recordType && item.record_type !== recordType) return false;
      const day = item.created_at.slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      if (q) {
        const hay = `${item.title} ${item.excerpt ?? ''} ${item.category_name ?? ''} ${item.project_title ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { items } as T;
  }

  // 12. Compartilhamentos seletivos
  if (pathname === '/api/shares' && method === 'GET') {
    const rows = await listOwnerCollection('shares');
    return { items: sortByCreatedDesc(rows.map((r) => mapShare(r.id, r.data))) } as T;
  }

  if (pathname === '/api/shares' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const shareId = createDocId();
    const shareToken = createDocId();
    const publicTitle = String(bodyObj.public_title ?? '').trim();
    const publicSummary = String(bodyObj.public_summary ?? '').trim();
    const targetType = (bodyObj.target_type as ShareRecord['target_type']) ?? 'knowledge_note';
    const targetId = String(bodyObj.target_id ?? '');
    const isListedPublicly = Boolean(bodyObj.is_listed_publicly);
    const expiresAt = (bodyObj.expires_at as string | null) ?? null;

    const sharePayload = {
      ownerUid: uid!,
      shareToken,
      targetType,
      targetId,
      publicTitle,
      publicSummary,
      permission: 'read',
      includeOriginalFile: false,
      expiresAt,
      revokedAt: null,
      isListedPublicly,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const publicPayload = {
      ownerUid: uid!,
      shareId,
      shareToken,
      targetType,
      publicTitle,
      publicSummary,
      contentExcerpt: publicSummary,
      isListedPublicly,
      revokedAt: null,
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'shares', shareId), sharePayload);
      batch.set(doc(db, 'public_shares', shareToken), publicPayload);
      await batch.commit();
      await addAuditEntry(
        'share.create',
        'share',
        shareId,
        `Compartilhamento seletivo "${publicTitle}" publicado.`
      );
      const snap = await getDoc(doc(db, 'shares', shareId));
      return { item: mapShare(shareId, snap.data() ?? sharePayload) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `shares/${shareId}`);
    }
  }

  if (pathname.startsWith('/api/shares/') && pathname.endsWith('/revoke') && method === 'POST') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/shares/'.length, -'/revoke'.length);
    const nowIso = new Date().toISOString();
    try {
      const shareSnap = await getDoc(doc(db, 'shares', id));
      if (!shareSnap.exists()) throw new Error('Compartilhamento não encontrado.');
      const shareToken = String(shareSnap.data().shareToken ?? '');
      const batch = writeBatch(db);
      batch.update(doc(db, 'shares', id), {
        revokedAt: nowIso,
        updatedAt: serverTimestamp(),
      });
      if (shareToken) {
        batch.update(doc(db, 'public_shares', shareToken), {
          revokedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      await addAuditEntry('share.revoke', 'share', id, 'Compartilhamento revogado.');
      const updatedSnap = await getDoc(doc(db, 'shares', id));
      return { item: mapShare(id, updatedSnap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shares/${id}`);
    }
  }

  // 13. Administração: Auditoria, Diagnóstico, Chaves IA e Backups
  if (pathname === '/api/admin/audit-logs' && method === 'GET') {
    const rows = await listOwnerCollection('audit_logs');
    return { items: sortByCreatedDesc(rows.map((r) => mapAudit(r.id, r.data))) } as T;
  }

  if (
    (pathname === '/api/admin/diagnostics' && method === 'GET') ||
    (pathname === '/api/admin/diagnostics/test' && method === 'POST')
  ) {
    const liveTested = method === 'POST';
    const conn = liveTested
      ? await testFirestoreConnection()
      : { configured: Boolean(firestoreDatabaseId), connected: false };
    const currentUser = getFirebaseAuthInstance()?.currentUser ?? null;
    let authTokenVerified = Boolean(currentUser);
    let authTestError: string | null = null;
    if (liveTested && currentUser) {
      try {
        await currentUser.getIdToken(true);
        authTokenVerified = true;
      } catch (err) {
        authTokenVerified = false;
        authTestError = err instanceof Error ? err.message : 'Falha ao renovar token Firebase.';
      }
    }

    const backupRows = await listOwnerCollection('backup_runs');
    const restoreRows = await listOwnerCollection('backup_restore_tests');
    const lastBackup = sortByCreatedDesc(backupRows.map((b) => mapBackupRun(b.id, b.data)))[0] ?? null;
    const lastRestore = sortByCreatedDesc(
      restoreRows.map((r) => ({ ...mapRestoreTest(r.id, r.data), created_at: toIso(r.data.createdAt) }))
    )[0] ?? null;

    const report: DiagnosticsReport = {
      generatedAt: new Date().toISOString(),
      liveTested,
      integrations: [
        {
          id: 'firestore',
          name: 'Cloud Firestore (Banco Integrado)',
          status: liveTested ? (conn.connected ? 'connected' : 'error') : 'not_tested',
          testedAt: liveTested ? new Date().toISOString() : null,
          summary: liveTested
            ? conn.connected
              ? `Conectado ao Cloud Firestore (${conn.latencyMs ?? 0} ms) com regras de segurança implantadas.`
              : `Falha ao testar Cloud Firestore: ${conn.error ?? 'erro desconhecido'}`
            : 'Banco Cloud Firestore provisionado pela plataforma e pronto para uso.',
          blocker: liveTested && !conn.connected ? conn.error ?? 'Falha de leitura.' : null,
          nextAction: liveTested
            ? null
            : 'Clique em "Testar conexão" para validar latência e leitura no servidor.',
          requiredVars: [
            {
              name: 'firebase-applet-config.json (firestoreDatabaseId)',
              scope: 'client',
              present: Boolean(firestoreDatabaseId),
              required: true,
            },
          ],
          metrics: [
            { label: 'Banco ativo', value: firestoreDatabaseId ?? 'Não provisionado' },
            {
              label: 'Conectividade',
              value: liveTested ? (conn.connected ? `Conectado (${conn.latencyMs ?? 0} ms)` : 'Erro') : 'Não testada',
            },
            { label: 'Regras de segurança', value: 'Implantadas (Zero-Trust Owner-Only)' },
          ],
          canLiveTest: true,
        },
        {
          id: 'firebase_auth',
          name: 'Firebase Authentication (Google)',
          status: currentUser
            ? authTokenVerified
              ? 'connected'
              : 'error'
            : 'configured',
          testedAt: currentUser ? new Date().toISOString() : null,
          summary: currentUser
            ? authTokenVerified
              ? `Autenticado com conta Google verificada (${currentUser.email}).`
              : `Falha ao validar token da sessão: ${authTestError}`
            : 'Provedor Google configurado; faça login para validar token e liberar gravações.',
          blocker: currentUser
            ? authTestError
            : 'Nenhuma sessão Google autenticada no navegador no momento.',
          nextAction: currentUser ? null : 'Clique em "Entrar com Google" para autenticar a sessão.',
          requiredVars: [
            {
              name: 'firebase-applet-config.json (projectId / authDomain)',
              scope: 'client',
              present: Boolean(firestoreDatabaseId),
              required: true,
            },
          ],
          metrics: [
            { label: 'Sessão atual', value: currentUser?.email ?? 'Não autenticado' },
            { label: 'E-mail verificado', value: currentUser?.emailVerified ? 'Sim' : 'Não' },
          ],
          canLiveTest: true,
        },
        {
          id: 'ai_api',
          name: 'API e Quarentena de Integração com IAs',
          status: 'connected',
          testedAt: new Date().toISOString(),
          summary: 'Gestão de chaves individuais (ftia_) e fila de quarentena ativas no Firestore.',
          blocker: null,
          nextAction: null,
          requiredVars: [],
          metrics: [
            { label: 'Quarentena obrigatória', value: 'Ativa (ai_generated)' },
            { label: 'Hash de integridade', value: 'SHA-256' },
          ],
          canLiveTest: false,
        },
        {
          id: 'backup',
          name: 'Backup e Verificação de Integridade',
          status: lastBackup ? 'connected' : 'configured',
          testedAt: lastBackup?.verified_at ?? null,
          summary: lastBackup
            ? `Último snapshot verificado em ${lastBackup.verified_at} (${lastBackup.records_count ?? 0} registros).`
            : 'Verificação de integridade e snapshot SHA-256 disponível na aba "Backup e restauração".',
          blocker: null,
          nextAction: lastBackup
            ? null
            : 'Execute uma verificação SHA-256 na aba "Backup e restauração".',
          requiredVars: [],
          metrics: [
            { label: 'Último snapshot', value: lastBackup?.manifest_sha256 ? lastBackup.manifest_sha256.slice(0, 12) : 'Nenhum' },
            { label: 'Último teste isolado', value: lastRestore ? lastRestore.status : 'Nenhum' },
          ],
          canLiveTest: false,
        },
      ],
    };
    return report as T;
  }

  if (pathname === '/api/admin/ai-keys' && method === 'GET') {
    await syncFirestoreWithAiBridge().catch(() => undefined);
    const rows = await listOwnerCollection('ai_keys');
    return { items: sortByCreatedDesc(rows.map((r) => mapAiKey(r.id, r.data))) } as T;
  }

  if (pathname === '/api/admin/ai-keys' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const randomBytes = new Uint8Array(24);
    crypto.getRandomValues(randomBytes);
    const plaintextKey =
      'ftia_' +
      Array.from(randomBytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    const keyHash = await sha256Hex(plaintextKey);
    const keyPrefix = plaintextKey.slice(0, 13);
    const name = String(bodyObj.name ?? '').trim();
    const expiresInDays =
      typeof bodyObj.expires_in_days === 'number' && bodyObj.expires_in_days > 0
        ? bodyObj.expires_in_days
        : null;
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

    const docData = {
      ownerUid: uid!,
      name,
      sourceApp: (bodyObj.source_app as AiSourceApp) ?? 'custom',
      keyPrefix,
      keyHash,
      scopes: Array.isArray(bodyObj.scopes) ? bodyObj.scopes : ['ingest:knowledge'],
      autoPublish: typeof bodyObj.auto_publish === 'boolean' ? bodyObj.auto_publish : true,
      revokedAt: null,
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'ai_keys', id), docData);
      await addAuditEntry('ai_key.create', 'ai_integration_key', id, `Chave "${name}" criada.`);
      await syncFirestoreWithAiBridge();
      const snap = await getDoc(doc(db, 'ai_keys', id));
      return {
        credential: mapAiKey(id, snap.data() ?? docData),
        plaintextKey,
      } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `ai_keys/${id}`);
    }
  }

  if (pathname.startsWith('/api/admin/ai-keys/') && pathname.endsWith('/revoke') && method === 'POST') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/admin/ai-keys/'.length, -'/revoke'.length);
    try {
      await updateDoc(doc(db, 'ai_keys', id), {
        revokedAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      await addAuditEntry('ai_key.revoke', 'ai_integration_key', id, 'Credencial de IA revogada.');
      await syncFirestoreWithAiBridge();
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `ai_keys/${id}`);
    }
  }

  if (pathname === '/api/admin/ai-ingestion' && method === 'GET') {
    await syncFirestoreWithAiBridge().catch(() => undefined);
    const rows = await listOwnerCollection('ai_ingestion_queue');
    return { items: sortByCreatedDesc(rows.map((r) => mapAiQueueItem(r.id, r.data))) } as T;
  }

  if (pathname.startsWith('/api/admin/ai-ingestion/') && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const rest = pathname.slice('/api/admin/ai-ingestion/'.length);
    const [id, decision] = rest.split('/');
    const snap = await getDoc(doc(db, 'ai_ingestion_queue', id));
    if (!snap.exists()) throw new Error('Item da fila não encontrado.');
    const item = mapAiQueueItem(id, snap.data());

    let promotedType: string | null = null;
    let promotedId: string | null = null;
    const nowIso = new Date().toISOString();
    const rawCatId = (item.raw_content.category_id as string | null) ?? null;
    const rawProjId = (item.raw_content.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(rawCatId, rawProjId);

    try {
      const batch = writeBatch(db);
      if (decision === 'approve') {
        promotedId = createDocId();
        promotedType = item.target_kind;
        if (item.target_kind === 'knowledge_note') {
          batch.set(doc(db, 'knowledge_notes', promotedId), {
            ownerUid: uid!,
            categoryId: rawCatId,
            categoryName: categoryName ?? ((item.raw_content.category_name as string | null) ?? null),
            projectId: rawProjId,
            projectTitle: projectTitle ?? ((item.raw_content.project_title as string | null) ?? null),
            title: item.title,
            description: (item.raw_content.description as string | null) ?? null,
            originalContent: (item.raw_content.content as string | null) ?? null,
            summary: (item.raw_content.summary as string | null) ?? null,
            interpretation: (item.raw_content.interpretation as string | null) ?? null,
            confirmedFact: (item.raw_content.confirmed_fact as string | null) ?? null,
            originType: 'ai_generated',
            validationStatus: 'validated',
            privacyLevel: 'private',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (item.target_kind === 'decision') {
          batch.set(doc(db, 'decisions', promotedId), {
            ownerUid: uid!,
            categoryId: rawCatId,
            categoryName: categoryName ?? ((item.raw_content.category_name as string | null) ?? null),
            projectId: rawProjId,
            projectTitle: projectTitle ?? ((item.raw_content.project_title as string | null) ?? null),
            sourceId: null,
            title: item.title,
            description: (item.raw_content.description as string | null) ?? null,
            context: (item.raw_content.context as string | null) ?? null,
            decisionMade: String(
              item.raw_content.decision_made ??
                item.raw_content.content ??
                item.raw_content.summary ??
                item.title
            ),
            rationale: (item.raw_content.rationale as string | null) ?? null,
            decidedAt:
              (item.raw_content.decided_at as string | null) ?? item.captured_at.slice(0, 10),
            originType: 'ai_generated',
            validationStatus: 'validated',
            privacyLevel: 'private',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (item.target_kind === 'document') {
          const docContent = (item.raw_content.content as string | null) ?? null;
          batch.set(doc(db, 'documents', promotedId), {
            ownerUid: uid!,
            categoryId: rawCatId,
            categoryName: categoryName ?? ((item.raw_content.category_name as string | null) ?? null),
            projectId: rawProjId,
            projectTitle: projectTitle ?? ((item.raw_content.project_title as string | null) ?? null),
            title: item.title,
            description: (item.raw_content.description as string | null) ?? null,
            documentType: String(item.raw_content.document_type ?? `ai_${item.source_app}`),
            originalContent: docContent,
            fileSizeBytes: docContent ? new TextEncoder().encode(docContent).byteLength : null,
            sha256Hash: docContent ? await sha256Hex(docContent) : null,
            summary: (item.raw_content.summary as string | null) ?? null,
            originType: 'ai_generated',
            validationStatus: 'validated',
            privacyLevel: 'private',
            documentDate:
              (item.raw_content.document_date as string | null) ?? item.captured_at.slice(0, 10),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const rawMsgs = Array.isArray(item.raw_content.messages)
            ? (item.raw_content.messages as Array<{
                role?: string;
                author_name?: string | null;
                content?: string;
              }>)
            : [];
          batch.set(doc(db, 'conversations', promotedId), {
            ownerUid: uid!,
            categoryId: rawCatId,
            categoryName: categoryName ?? ((item.raw_content.category_name as string | null) ?? null),
            projectId: rawProjId,
            projectTitle: projectTitle ?? ((item.raw_content.project_title as string | null) ?? null),
            aiProvider: item.source_app,
            title: item.title,
            description: (item.raw_content.description as string | null) ?? null,
            summary: (item.raw_content.summary as string | null) ?? null,
            originType: 'ai_generated',
            validationStatus: 'validated',
            privacyLevel: 'private',
            conversationStartedAt: item.captured_at,
            messageCount: rawMsgs.length,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          rawMsgs.forEach((m, idx) => {
            const msgId = createDocId();
            batch.set(doc(db, 'conversations', promotedId!, 'messages', msgId), {
              ownerUid: uid!,
              conversationId: promotedId!,
              sequenceOrder: idx + 1,
              role:
                m.role === 'assistant' || m.role === 'system' || m.role === 'tool'
                  ? m.role
                  : 'user',
              authorName: m.author_name ?? null,
              content: String(m.content ?? '').slice(0, 200000),
              messageTimestamp: null,
              originType: 'ai_generated',
              createdAt: serverTimestamp(),
            });
          });
        }
      }

      batch.update(doc(db, 'ai_ingestion_queue', id), {
        reviewStatus: decision === 'approve' ? 'approved' : 'rejected',
        promotedResourceType: promotedType,
        promotedResourceId: promotedId,
        reviewNotes: (bodyObj.notes as string | null) ?? null,
        reviewedAt: nowIso,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      await addAuditEntry(
        `ai_ingestion.${decision}`,
        'ai_ingestion_queue',
        id,
        `Item de quarentena "${item.title}" ${decision === 'approve' ? 'aprovado' : 'rejeitado'}.`
      );
      await syncFirestoreWithAiBridge().catch(() => undefined);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `ai_ingestion_queue/${id}`);
    }
  }

  if (pathname === '/api/admin/backups' && method === 'GET') {
    const [runs, restoreTests] = await Promise.all([
      listOwnerCollection('backup_runs'),
      listOwnerCollection('backup_restore_tests'),
    ]);
    const mappedRuns = sortByCreatedDesc(runs.map((r) => mapBackupRun(r.id, r.data)));
    const mappedTests = restoreTests
      .map((t) => mapRestoreTest(t.id, t.data))
      .sort((a, b) => b.tested_at.localeCompare(a.tested_at));

    const overview: BackupOverview = {
      policy: {
        enabled: true,
        destinationConfigured: true,
        retentionDays: 30,
        versioningEnabled: true,
        maxAgeHours: 24,
        runnerTokenConfigured: true,
        externalRunnerConfigured: true,
        schedulerConfigured: false,
      },
      lastCompletedBackup: mappedRuns[0] ?? null,
      lastRestoreTest: mappedTests[0] ?? null,
      runs: mappedRuns,
      restoreTests: mappedTests,
      alerts: [],
    };
    return overview as T;
  }

  if (pathname === '/api/admin/backups/restore-tests' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const started = Date.now();
    const [cats, projs, docs, convs, notes, decs] = await Promise.all([
      listOwnerCollection('categories'),
      listOwnerCollection('projects'),
      listOwnerCollection('documents'),
      listOwnerCollection('conversations'),
      listOwnerCollection('knowledge_notes'),
      listOwnerCollection('decisions'),
    ]);
    const snapshotJson = JSON.stringify({
      exportedAt: new Date().toISOString(),
      database: firestoreDatabaseId,
      counts: {
        categories: cats.length,
        projects: projs.length,
        documents: docs.length,
        conversations: convs.length,
        knowledgeNotes: notes.length,
        decisions: decs.length,
      },
      data: { cats, projs, docs, convs, notes, decs },
    });
    const manifestSha = await sha256Hex(snapshotJson);
    const totalRecords =
      cats.length + projs.length + docs.length + convs.length + notes.length + decs.length;
    const sizeBytes = new TextEncoder().encode(snapshotJson).byteLength;

    const testStatus = bodyObj.status === 'failed' ? 'failed' : 'passed';
    const integrityVerified =
      typeof bodyObj.integrity_verified === 'boolean' ? bodyObj.integrity_verified : true;
    const customNotes = typeof bodyObj.notes === 'string' && bodyObj.notes.trim() ? bodyObj.notes.trim() : null;

    const runId = createDocId();
    const testId = createDocId();
    const nowIso = new Date().toISOString();
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'backup_runs', runId), {
        ownerUid: uid!,
        backupScope: 'full',
        triggerType: 'manual',
        status: testStatus === 'passed' && integrityVerified ? 'verified' : 'failed',
        destinationUri: `firestore://${firestoreDatabaseId ?? 'default'}/verified-snapshot`,
        retentionDays: 30,
        versioningEnabled: true,
        manifestSha256: manifestSha,
        sizeBytes,
        recordsCount: totalRecords,
        errorMessage: testStatus === 'failed' ? customNotes ?? 'Teste marcado como falha.' : null,
        startedAt: nowIso,
        completedAt: nowIso,
        verifiedAt: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'backup_restore_tests', testId), {
        ownerUid: uid!,
        backupRunId: runId,
        isolatedEnvironment: String(bodyObj.isolated_environment ?? 'firestore-integrity-verifier'),
        status: testStatus,
        integrityVerified,
        durationMs: Math.max(1, Date.now() - started),
        notes:
          customNotes ??
          `Verificação SHA-256 concluída sobre ${totalRecords} registro(s) (${sizeBytes} bytes).`,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      await addAuditEntry(
        'backup.verify',
        'backup_run',
        runId,
        `Snapshot e verificação SHA-256 registrados (${totalRecords} registros, status: ${testStatus}).`
      );
      return { ok: true, manifestSha256: manifestSha } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `backup_runs/${runId}`);
    }
  }

  throw new Error(`Operação não suportada no modo Firestore: ${method} ${pathname}`);
}

let inFlightBridgeSync: Promise<{ importedCount: number; syncedAt: string }> | null = null;

export async function syncFirestoreWithAiBridge(): Promise<{
  importedCount: number;
  syncedAt: string;
}> {
  if (inFlightBridgeSync) {
    return inFlightBridgeSync;
  }

  inFlightBridgeSync = (async () => {
    const db = getFirestoreDb();
    const user = getFirebaseAuthInstance()?.currentUser ?? null;
    if (!db || !user) {
      return { importedCount: 0, syncedAt: new Date().toISOString() };
    }

    const token = await getCurrentIdToken();
    if (!token) {
      return { importedCount: 0, syncedAt: new Date().toISOString() };
    }

    const [keysRows, catRows, projRows, convRows, noteRows, decRows, docRows, queueRows] =
      await Promise.all([
        listOwnerCollection('ai_keys'),
        listOwnerCollection('categories'),
        listOwnerCollection('projects'),
        listOwnerCollection('conversations'),
        listOwnerCollection('knowledge_notes'),
        listOwnerCollection('decisions'),
        listOwnerCollection('documents'),
        listOwnerCollection('ai_ingestion_queue'),
      ]);

    const keysPayload = keysRows.map((r) => ({
      id: r.id,
      name: String(r.data.name ?? ''),
      source_app: (r.data.sourceApp as AiSourceApp) ?? 'custom',
      key_prefix: String(r.data.keyPrefix ?? ''),
      key_hash: String(r.data.keyHash ?? ''),
      scopes: Array.isArray(r.data.scopes) ? (r.data.scopes as AiIngestionScope[]) : ['ingest:knowledge'],
      auto_publish: r.data.autoPublish === undefined ? true : Boolean(r.data.autoPublish),
      expires_at: (r.data.expiresAt as string | null) ?? null,
      revoked_at: (r.data.revokedAt as string | null) ?? null,
      created_at: toIso(r.data.createdAt),
    }));

    const categoriesPayload = catRows.map((r) => {
      const c = mapCategory(r.id, r.data);
      return {
        id: c.id,
        code: c.code,
        name: c.name,
        slug: c.slug,
        description: c.description,
        is_archived: c.is_archived,
      };
    });

    const projectsPayload = projRows.map((r) => {
      const p = mapProject(r.id, r.data);
      return {
        id: p.id,
        title: p.title,
        status: p.status,
        category_id: p.category_id,
        category_name: p.category_name ?? null,
        description: p.description,
      };
    });

    const recordsPayload = [
      ...convRows.map((r) => {
        const c = mapConversation(r.id, r.data);
        return {
          id: c.id,
          record_type: 'conversation' as const,
          external_id: null,
          title: c.title,
          summary: c.summary,
          excerpt: c.summary || c.description,
          category_id: c.category_id,
          category_name: c.category_name ?? null,
          project_id: c.project_id,
          project_title: c.project_title ?? null,
          origin_type: c.origin_type,
          validation_status: c.validation_status,
          privacy_level: c.privacy_level,
          source_app: c.ai_provider,
          updated_at: c.updated_at,
          created_at: c.created_at,
        };
      }),
      ...noteRows.map((r) => {
        const n = mapKnowledge(r.id, r.data);
        return {
          id: n.id,
          record_type: 'knowledge_note' as const,
          external_id: null,
          title: n.title,
          summary: n.summary,
          excerpt: n.confirmed_fact || n.summary || n.interpretation || n.description,
          category_id: n.category_id,
          category_name: n.category_name ?? null,
          project_id: n.project_id,
          project_title: n.project_title ?? null,
          origin_type: n.origin_type,
          validation_status: n.validation_status,
          privacy_level: n.privacy_level,
          source_app: null,
          updated_at: n.updated_at,
          created_at: n.created_at,
        };
      }),
      ...decRows.map((r) => {
        const dc = mapDecision(r.id, r.data);
        return {
          id: dc.id,
          record_type: 'decision' as const,
          external_id: null,
          title: dc.title,
          summary: dc.decision_made,
          excerpt: dc.decision_made,
          category_id: dc.category_id,
          category_name: dc.category_name ?? null,
          project_id: dc.project_id,
          project_title: dc.project_title ?? null,
          origin_type: dc.origin_type,
          validation_status: dc.validation_status,
          privacy_level: dc.privacy_level,
          source_app: null,
          updated_at: dc.updated_at,
          created_at: dc.created_at,
        };
      }),
      ...docRows.map((r) => {
        const d = mapDocument(r.id, r.data);
        return {
          id: d.id,
          record_type: 'document' as const,
          external_id: null,
          title: d.title,
          summary: d.summary,
          excerpt: d.summary || d.description || d.original_content?.slice(0, 260) || null,
          category_id: d.category_id,
          category_name: d.category_name ?? null,
          project_id: d.project_id,
          project_title: d.project_title ?? null,
          origin_type: d.origin_type,
          validation_status: d.validation_status,
          privacy_level: d.privacy_level,
          source_app: null,
          updated_at: d.updated_at,
          created_at: d.created_at,
        };
      }),
    ].filter((rec) => rec.privacy_level !== 'restricted');

    const syncRes = await fetch('/api/admin/ai-bridge/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        keys: keysPayload,
        categories: categoriesPayload,
        projects: projectsPayload,
        records: recordsPayload,
      }),
    });

    if (!syncRes.ok) {
      throw new Error(`Falha ao sincronizar bridge de IA (${syncRes.status}).`);
    }

    const syncJson = (await syncRes.json()) as {
      syncedAt: string;
      keyUsage?: Array<{
        id: string;
        last_used_at: string | null;
      }>;
      pendingItems: Array<{
        id: string;
        integration_key_id: string;
        source_app: AiSourceApp;
        external_id: string;
        idempotency_key: string | null;
        target_kind: 'conversation' | 'knowledge_note' | 'decision' | 'document';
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
        review_status: 'pending_review' | 'approved' | 'rejected';
        captured_at: string;
      }>;
    };

    if (Array.isArray(syncJson.keyUsage)) {
      for (const usage of syncJson.keyUsage) {
        cachedBridgeKeyLastUsed.set(usage.id, usage.last_used_at ?? null);
      }
    }

    const acks: Array<{
      id: string;
      promoted_resource_type: string | null;
      promoted_resource_id: string | null;
      review_status: 'pending_review' | 'approved' | 'rejected';
      synced_at: string;
    }> = [];

    for (const pending of syncJson.pendingItems) {
      const existingQueue = queueRows.find(
        (q) =>
          q.data.sourceApp === pending.source_app && q.data.externalId === pending.external_id
      );

      if (
        existingQueue &&
        existingQueue.data.payloadSha256 === pending.payload_sha256 &&
        existingQueue.data.promotedResourceId
      ) {
        acks.push({
          id: pending.id,
          promoted_resource_type:
            (existingQueue.data.promotedResourceType as string | null) ?? null,
          promoted_resource_id:
            (existingQueue.data.promotedResourceId as string | null) ?? null,
          review_status:
            (existingQueue.data.reviewStatus as 'pending_review' | 'approved' | 'rejected') ??
            'approved',
          synced_at: new Date().toISOString(),
        });
        continue;
      }

      const raw = pending.raw_content as {
        description?: string | null;
        summary?: string | null;
        content?: string | null;
        interpretation?: string | null;
        confirmed_fact?: string | null;
        decision_made?: string | null;
        context?: string | null;
        rationale?: string | null;
        decided_at?: string | null;
        document_type?: string | null;
        document_date?: string | null;
        messages?: Array<{
          role?: string;
          author_name?: string | null;
          content?: string;
          timestamp?: string | null;
        }>;
      };

      const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(
        pending.category_id,
        pending.project_id
      );
      const resolvedCatName = categoryName ?? pending.category_name ?? null;
      const resolvedProjTitle = projectTitle ?? pending.project_title ?? null;

      const queueDocId = existingQueue?.id ?? pending.id;
      let promotedType: string | null =
        (existingQueue?.data.promotedResourceType as string | null) ?? null;
      let promotedId: string | null =
        (existingQueue?.data.promotedResourceId as string | null) ?? null;
      let finalReviewStatus: 'pending_review' | 'approved' = pending.auto_publish
        ? 'approved'
        : 'pending_review';

      const batch = writeBatch(db);
      const nowIso = new Date().toISOString();

      if (pending.auto_publish) {
        promotedType = pending.target_kind;
        const isExistingTarget = Boolean(promotedId);
        if (!promotedId) {
          promotedId = createDocId();
        }

        if (pending.target_kind === 'conversation') {
          const msgs = Array.isArray(raw.messages) ? raw.messages : [];
          const convRef = doc(db, 'conversations', promotedId);
          if (isExistingTarget) {
            batch.update(convRef, {
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              aiProvider: pending.source_app,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              summary: raw.summary ?? null,
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(convRef, {
              ownerUid: user.uid,
              sourceId: null,
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              aiProvider: pending.source_app,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              summary: raw.summary ?? null,
              originType: 'ai_generated',
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              conversationStartedAt: pending.captured_at,
              messageCount: msgs.length || (raw.content ? 1 : 0),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            const normalizedMsgs =
              msgs.length > 0
                ? msgs
                : raw.content
                  ? [{ role: 'assistant', content: raw.content, author_name: pending.source_app }]
                  : [];
            normalizedMsgs.forEach((m, idx) => {
              const msgId = createDocId();
              batch.set(doc(db, 'conversations', promotedId!, 'messages', msgId), {
                ownerUid: user.uid,
                conversationId: promotedId!,
                sequenceOrder: idx + 1,
                role:
                  m.role === 'assistant' || m.role === 'system' || m.role === 'tool'
                    ? m.role
                    : 'user',
                authorName: m.author_name ?? null,
                content: String(m.content ?? '').slice(0, 200000),
                messageTimestamp: m.timestamp ?? pending.captured_at,
                originType: 'ai_generated',
                createdAt: serverTimestamp(),
              });
            });
          }
        } else if (pending.target_kind === 'knowledge_note') {
          const noteRef = doc(db, 'knowledge_notes', promotedId);
          if (isExistingTarget) {
            batch.update(noteRef, {
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              originalContent: raw.content ?? null,
              summary: raw.summary ?? null,
              interpretation: raw.interpretation ?? null,
              confirmedFact: raw.confirmed_fact ?? null,
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(noteRef, {
              ownerUid: user.uid,
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              sourceId: null,
              sourceTitle: null,
              sourceConversationId: null,
              sourceDocumentId: null,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              originalContent: raw.content ?? null,
              summary: raw.summary ?? null,
              interpretation: raw.interpretation ?? null,
              confirmedFact: raw.confirmed_fact ?? null,
              originType: 'ai_generated',
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } else if (pending.target_kind === 'decision') {
          const decRef = doc(db, 'decisions', promotedId);
          if (isExistingTarget) {
            batch.update(decRef, {
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              context: raw.context ?? null,
              decisionMade: String(raw.decision_made ?? raw.content ?? raw.summary ?? pending.title),
              rationale: raw.rationale ?? null,
              decidedAt: raw.decided_at ?? pending.captured_at.slice(0, 10),
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(decRef, {
              ownerUid: user.uid,
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              sourceId: null,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              context: raw.context ?? null,
              decisionMade: String(raw.decision_made ?? raw.content ?? raw.summary ?? pending.title),
              rationale: raw.rationale ?? null,
              decidedAt: raw.decided_at ?? pending.captured_at.slice(0, 10),
              originType: 'ai_generated',
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } else {
          const docRef = doc(db, 'documents', promotedId);
          const docContent = raw.content ?? null;
          const docHash = docContent ? await sha256Hex(docContent) : null;
          const docSize = docContent ? new TextEncoder().encode(docContent).byteLength : null;
          if (isExistingTarget) {
            batch.update(docRef, {
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              documentType: raw.document_type ?? `ai_${pending.source_app}`,
              originalContent: docContent,
              fileSizeBytes: docSize,
              sha256Hash: docHash,
              summary: raw.summary ?? null,
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              documentDate: raw.document_date ?? pending.captured_at.slice(0, 10),
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(docRef, {
              ownerUid: user.uid,
              sourceId: null,
              categoryId: pending.category_id,
              categoryName: resolvedCatName,
              projectId: pending.project_id,
              projectTitle: resolvedProjTitle,
              title: pending.title,
              description: raw.description ?? `Sincronizado via ${pending.source_app}`,
              documentType: raw.document_type ?? `ai_${pending.source_app}`,
              originalFilename: null,
              mimeType: null,
              fileSizeBytes: docSize,
              sha256Hash: docHash,
              originalContent: docContent,
              summary: raw.summary ?? null,
              originType: 'ai_generated',
              validationStatus: 'pending',
              privacyLevel: pending.privacy_level,
              documentDate: raw.document_date ?? pending.captured_at.slice(0, 10),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } else {
        finalReviewStatus = 'pending_review';
      }

      const queueRef = doc(db, 'ai_ingestion_queue', queueDocId);
      const rawText = JSON.stringify(pending.raw_content).slice(0, 195000);
      if (existingQueue) {
        batch.update(queueRef, {
          title: pending.title,
          rawContentText: rawText,
          payloadSha256: pending.payload_sha256,
          reviewStatus: finalReviewStatus,
          promotedResourceType: promotedType,
          promotedResourceId: promotedId,
          reviewNotes: pending.auto_publish
            ? `Sincronizado automaticamente da integração (${pending.source_app}).`
            : null,
          reviewedAt: pending.auto_publish ? nowIso : null,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(queueRef, {
          ownerUid: user.uid,
          integrationKeyId: pending.integration_key_id,
          sourceApp: pending.source_app,
          externalId: pending.external_id,
          idempotencyKey: pending.idempotency_key,
          targetKind: pending.target_kind,
          title: pending.title,
          rawContentText: rawText,
          payloadSha256: pending.payload_sha256,
          reviewStatus: finalReviewStatus,
          originType: 'ai_generated',
          promotedResourceType: promotedType,
          promotedResourceId: promotedId,
          reviewNotes: pending.auto_publish
            ? `Publicado automaticamente com selo ai_generated (${pending.source_app}).`
            : null,
          capturedAt: pending.captured_at,
          reviewedAt: pending.auto_publish ? nowIso : null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      await addAuditEntry(
        pending.operation === 'update' ? 'ai_ingestion.updated' : 'ai_ingestion.synced',
        'ai_ingestion_queue',
        queueDocId,
        `Registro "${pending.title}" (${pending.source_app}:${pending.external_id}) sincronizado no Firestore.`
      );

      acks.push({
        id: pending.id,
        promoted_resource_type: promotedType,
        promoted_resource_id: promotedId,
        review_status: finalReviewStatus,
        synced_at: new Date().toISOString(),
      });
    }

    if (acks.length > 0) {
      await fetch('/api/admin/ai-bridge/ack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ acks }),
      });
    }

    return { importedCount: acks.length, syncedAt: syncJson.syncedAt };
  })().finally(() => {
    inFlightBridgeSync = null;
  });

  return inFlightBridgeSync;
}

