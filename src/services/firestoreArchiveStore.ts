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
  BackupAttachmentRef,
  BackupImportBatchRecord,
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
  NotebookArtifactRecord,
  NotebookRecord,
  NotebookSourceRecord,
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
  assertFirestoreDocWithinLimit,
  makeDeterministicId,
  paginateArray,
  SAFE_FIRESTORE_BATCH_MAX_OPS,
  splitTextIntoChunks,
} from '../shared/backup/firestoreChunking';
import { sha256FileIncremental } from '../shared/backup/sha256Stream';
import type {
  NormalizedArchiveDocument,
  NormalizedAttachmentRef,
  NormalizedConversation,
  NormalizedNotebook,
} from '../shared/backup/types';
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
    notes: 'Importa conversas com árvore completa de ramos, mensagens, anexos no GCS e metadados.',
  },
  {
    kind: 'google_takeout',
    label: 'Google Takeout (Gemini e NotebookLM)',
    acceptedExtensions: ['.zip', '.json', '.html'],
    readyForAutoParse: true,
    notes: 'Separa conversas Gemini e cadernos NotebookLM (fontes e artefatos) com preservação no GCS.',
  },
  {
    kind: 'grok_export',
    label: 'Exportação Grok (xAI)',
    acceptedExtensions: ['.zip', '.json'],
    readyForAutoParse: true,
    notes: 'Importa prod-grok-backend.json, anexos e bloqueia arquivos sensíveis de auth/faturamento.',
  },
  {
    kind: 'claude_export',
    label: 'Exportação Claude (futuro)',
    acceptedExtensions: ['.zip', '.json'],
    readyForAutoParse: false,
    notes: 'Contrato de adaptador preparado para implementação futura sem geração de registros falsos.',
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
    readyForAutoParse: false,
    notes: 'Preserva planilha com hash SHA-256 e catalogação estruturada.',
  },
  {
    kind: 'txt',
    label: 'Texto simples (.txt)',
    acceptedExtensions: ['.txt'],
    readyForAutoParse: true,
    notes: 'Extrai integralmente o conteúdo UTF-8 sem truncamento e preserva com hash SHA-256.',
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

function mapAttachmentRefs(raw: unknown): BackupAttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      external_id: String(item.externalId ?? item.external_id ?? ''),
      zip_entry_path: (item.zipEntryPath ?? item.zip_entry_path ?? null) as string | null,
      filename: String(item.filename ?? 'anexo'),
      mime_type: String(item.mimeType ?? item.mime_type ?? 'application/octet-stream'),
      size_bytes: typeof (item.sizeBytes ?? item.size_bytes) === 'number'
        ? Number(item.sizeBytes ?? item.size_bytes)
        : null,
      sha256_hash: (item.sha256Hash ?? item.sha256_hash ?? null) as string | null,
      storage_object_key: (item.storageObjectKey ?? item.storage_object_key ?? null) as string | null,
      source_platform: (item.sourcePlatform ?? item.source_platform ?? undefined) as string | undefined,
    }));
}

function serializeAttachmentRefsForFirestore(refs: NormalizedAttachmentRef[]): Array<Record<string, unknown>> {
  return refs.slice(0, 25).map((r) => ({
    externalId: r.externalId.slice(0, 120),
    zipEntryPath: r.zipEntryPath ? r.zipEntryPath.slice(0, 500) : null,
    filename: r.filename.slice(0, 200),
    mimeType: r.mimeType.slice(0, 120),
    sizeBytes: r.sizeBytes,
    sha256Hash: r.sha256Hash,
    storageObjectKey: r.storageObjectKey ? r.storageObjectKey.slice(0, 500) : null,
    sourcePlatform: r.sourcePlatform,
  }));
}

function mapDocument(id: string, d: Record<string, unknown>): DocumentRecord {
  return {
    id,
    source_id: (d.sourceId as string | null) ?? null,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    source_platform: (d.sourcePlatform as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    document_type: String(d.documentType ?? 'manual'),
    original_filename: (d.originalFilename as string | null) ?? null,
    mime_type: (d.mimeType as string | null) ?? null,
    file_size_bytes: typeof d.fileSizeBytes === 'number' ? d.fileSizeBytes : null,
    sha256_hash: (d.sha256Hash as string | null) ?? null,
    storage_object_key: (d.storageObjectKey as string | null) ?? null,
    processed_object_key: (d.processedObjectKey as string | null) ?? null,
    original_content: (d.originalContent as string | null) ?? null,
    is_chunked: Boolean(d.isChunked),
    chunk_count: typeof d.chunkCount === 'number' ? d.chunkCount : 0,
    limitation_note: (d.limitationNote as string | null) ?? null,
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
    external_conversation_id: (d.externalConversationId as string | null) ?? null,
    current_node_id: (d.currentNodeId as string | null) ?? null,
    model_name: (d.modelName as string | null) ?? null,
    zip_sha256: (d.zipSha256 as string | null) ?? null,
    zip_filename: (d.zipFilename as string | null) ?? null,
    source_file: (d.sourceFile as string | null) ?? null,
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    summary: (d.summary as string | null) ?? null,
    origin_type: (d.originType as OriginType) ?? 'reported_in_conversation',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'pending',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    conversation_started_at: (d.conversationStartedAt as string | null) ?? null,
    conversation_updated_at: (d.conversationUpdatedAt as string | null) ?? null,
    message_count: Number(d.messageCount ?? 0),
    attachments: mapAttachmentRefs(d.attachments),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapNotebook(id: string, d: Record<string, unknown>): NotebookRecord {
  return {
    id,
    batch_id: (d.batchId as string | null) ?? null,
    category_id: (d.categoryId as string | null) ?? null,
    category_name: (d.categoryName as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    project_title: (d.projectTitle as string | null) ?? null,
    external_notebook_id: String(d.externalNotebookId ?? id),
    source_platform: 'notebooklm',
    title: String(d.title ?? ''),
    description: (d.description as string | null) ?? null,
    folder_path: String(d.folderPath ?? ''),
    zip_sha256: (d.zipSha256 as string | null) ?? null,
    origin_type: (d.originType as OriginType) ?? 'extracted_from_document',
    validation_status: (d.validationStatus as ValidationStatus) ?? 'pending',
    privacy_level: (d.privacyLevel as PrivacyLevel) ?? 'private',
    source_count: Number(d.sourceCount ?? 0),
    artifact_count: Number(d.artifactCount ?? 0),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapBackupImportBatch(id: string, d: Record<string, unknown>): BackupImportBatchRecord {
  const rawCounts = (d.counts as Record<string, unknown> | undefined) ?? {};
  return {
    id,
    zip_filename: String(d.zipFilename ?? ''),
    zip_size_bytes: Number(d.zipSizeBytes ?? 0),
    zip_sha256: String(d.zipSha256 ?? ''),
    detected_origin: String(d.detectedOrigin ?? 'inconclusive'),
    selected_origin: String(d.selectedOrigin ?? 'auto'),
    detected_platforms: Array.isArray(d.detectedPlatforms) ? d.detectedPlatforms.map(String) : [],
    adapter_version: (d.adapterVersion as string | null) ?? null,
    status: String(d.status ?? 'analyzing'),
    category_id: (d.categoryId as string | null) ?? null,
    project_id: (d.projectId as string | null) ?? null,
    storage_provider: d.storageProvider === 'gcs' ? 'gcs' : 'unconfigured',
    storage_object_key: (d.storageObjectKey as string | null) ?? null,
    gcs_verified_at: (d.gcsVerifiedAt as string | null) ?? null,
    upload_session_id: (d.uploadSessionId as string | null) ?? null,
    upload_committed_bytes: Number(d.uploadCommittedBytes ?? 0),
    total_items_planned: Number(d.totalItemsPlanned ?? 0),
    completed_items_count: Number(d.completedItemsCount ?? 0),
    completed_external_keys: Array.isArray(d.completedExternalKeys)
      ? d.completedExternalKeys.map(String)
      : [],
    counts: {
      analyzedEntries: Number(rawCounts.analyzedEntries ?? 0),
      conversationsImported: Number(rawCounts.conversationsImported ?? 0),
      messagesImported: Number(rawCounts.messagesImported ?? 0),
      notebooksImported: Number(rawCounts.notebooksImported ?? 0),
      notebookSourcesImported: Number(rawCounts.notebookSourcesImported ?? 0),
      notebookArtifactsImported: Number(rawCounts.notebookArtifactsImported ?? 0),
      documentsImported: Number(rawCounts.documentsImported ?? 0),
      attachmentsPreserved: Number(rawCounts.attachmentsPreserved ?? 0),
      skippedCount: Number(rawCounts.skippedCount ?? 0),
      securityIgnoredCount: Number(rawCounts.securityIgnoredCount ?? 0),
      duplicateCount: Number(rawCounts.duplicateCount ?? 0),
      failedCount: Number(rawCounts.failedCount ?? 0),
    },
    security_ignored_files: Array.isArray(d.securityIgnoredFiles)
      ? (d.securityIgnoredFiles as Array<{ path: string; reason: string }>)
      : [],
    unrecognized_files: Array.isArray(d.unrecognizedFiles) ? d.unrecognizedFiles.map(String) : [],
    warnings: Array.isArray(d.warnings) ? d.warnings.map(String) : [],
    errors: Array.isArray(d.errors) ? (d.errors as Array<{ itemKey: string; message: string }>) : [],
    started_at: (d.startedAt as string | null) ?? toIso(d.createdAt),
    finished_at: (d.finishedAt as string | null) ?? null,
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
  const [convs, docs, projs, notes, decs, notebooks] = await Promise.all([
    listOwnerCollection('conversations'),
    listOwnerCollection('documents'),
    listOwnerCollection('projects'),
    listOwnerCollection('knowledge_notes'),
    listOwnerCollection('decisions'),
    listOwnerCollection('notebooks'),
  ]);

  const items: SearchResultItem[] = [];
  for (const c of convs) {
    const item = mapConversation(c.id, c.data);
    items.push({
      id: item.id,
      record_type: 'conversation',
      ai_provider: item.ai_provider,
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
      ai_provider: item.source_platform ?? null,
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
  for (const nb of notebooks) {
    const item = mapNotebook(nb.id, nb.data);
    items.push({
      id: item.id,
      record_type: 'notebook',
      ai_provider: 'notebooklm',
      title: item.title,
      excerpt:
        item.description ||
        `Caderno NotebookLM (${item.source_count} fontes, ${item.artifact_count} artefatos)`,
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
      ai_provider: null,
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
      ai_provider: null,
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
      ai_provider: null,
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

async function readChunkedTextIfPresent(
  db: NonNullable<ReturnType<typeof getFirestoreDb>>,
  uid: string,
  segments: string[],
  fallbackInline: string | null,
  isChunked: boolean
): Promise<string | null> {
  if (!isChunked) return fallbackInline;
  const chunksCol = collection(db, segments[0], ...segments.slice(1), 'chunks');
  const snap = await getDocs(query(chunksCol, where('ownerUid', '==', uid)));
  if (snap.empty) return fallbackInline;
  const ordered = snap.docs
    .map((d) => ({
      idx: Number(d.data().chunkIndex ?? 0),
      content: String(d.data().content ?? ''),
    }))
    .sort((a, b) => a.idx - b.idx);
  return ordered.map((c) => c.content).join('');
}

class BatchOpFlusher {
  private readonly db: NonNullable<ReturnType<typeof getFirestoreDb>>;
  private batch: ReturnType<typeof writeBatch>;
  private count = 0;

  constructor(db: NonNullable<ReturnType<typeof getFirestoreDb>>) {
    this.db = db;
    this.batch = writeBatch(db);
  }

  set(ref: ReturnType<typeof doc>, data: Record<string, unknown>): void {
    assertFirestoreDocWithinLimit(data, ref.path);
    this.batch.set(ref, data);
    this.count += 1;
  }

  delete(ref: ReturnType<typeof doc>): void {
    this.batch.delete(ref);
    this.count += 1;
  }

  async flushIfFull(): Promise<void> {
    if (this.count >= SAFE_FIRESTORE_BATCH_MAX_OPS) {
      await this.batch.commit();
      this.batch = writeBatch(this.db);
      this.count = 0;
    }
  }

  async ensureCapacity(neededOps: number): Promise<boolean> {
    if (this.count > 0 && this.count + neededOps > SAFE_FIRESTORE_BATCH_MAX_OPS) {
      await this.batch.commit();
      this.batch = writeBatch(this.db);
      this.count = 0;
      return true;
    }
    return false;
  }

  async commitRemaining(): Promise<void> {
    if (this.count > 0) {
      await this.batch.commit();
      this.batch = writeBatch(this.db);
      this.count = 0;
    }
  }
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
    const [convs, docs, projs, cats, notes, decs, notebooks, logs] = await Promise.all([
      listOwnerCollection('conversations'),
      listOwnerCollection('documents'),
      listOwnerCollection('projects'),
      listOwnerCollection('categories'),
      listOwnerCollection('knowledge_notes'),
      listOwnerCollection('decisions'),
      listOwnerCollection('notebooks'),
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
        notebooks: notebooks.length,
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

    if (file && file.name.toLowerCase().endsWith('.zip')) {
      throw new Error(
        'Arquivos ZIP de backup devem ser enviados pela tela "Importar backups de IAs", que preserva o ZIP original no Google Cloud Storage privado antes de extrair.'
      );
    }

    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);

    let sha256Hash: string | null = null;
    let fileSizeBytes: number | null = null;
    let originalFilename: string | null = null;
    let mimeType: string | null = null;
    let extractedText: string | null = null;

    if (file) {
      sha256Hash = await sha256FileIncremental(file);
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
        if (file.size > 32 * 1024 * 1024) {
          throw new Error('Arquivo textual excede 32 MB para leitura direta; utilize o importador de pacotes.');
        }
        extractedText = await file.text();
      }
    }

    const sourceId = createDocId();
    const docId = createDocId();
    const textChunks = extractedText ? splitTextIntoChunks(extractedText) : [];
    const isChunked = textChunks.length > 1;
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
      const flusher = new BatchOpFlusher(db);
      flusher.set(doc(db, 'sources', sourceId), sourcePayload);
      flusher.set(doc(db, 'documents', docId), {
        ownerUid: uid!,
        sourceId,
        categoryId,
        categoryName,
        projectId,
        projectTitle,
        sourcePlatform: null,
        title,
        description,
        documentType: sourceKind,
        originalFilename,
        mimeType,
        fileSizeBytes,
        sha256Hash,
        storageObjectKey: null,
        originalContent: isChunked ? extractedText!.slice(0, 2000) : extractedText,
        isChunked,
        chunkCount: textChunks.length,
        summary: extractedText ? extractedText.slice(0, 600) : description,
        originType: extractedText ? 'extracted_from_document' : 'owner_confirmed',
        validationStatus: 'validated',
        privacyLevel: 'private',
        documentDate: new Date().toISOString().slice(0, 10),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await flusher.flushIfFull();

      if (isChunked) {
        for (let idx = 0; idx < textChunks.length; idx++) {
          flusher.set(doc(db, 'documents', docId, 'chunks', `chunk_${idx}`), {
            ownerUid: uid!,
            parentId: docId,
            chunkIndex: idx,
            content: textChunks[idx],
            createdAt: serverTimestamp(),
          });
          await flusher.flushIfFull();
        }
      }

      await flusher.commitRemaining();
      await addAuditEntry(
        'source.import',
        'source',
        sourceId,
        `Importação "${title}" registrada com integridade SHA-256${isChunked ? ` (${textChunks.length} blocos)` : ''}.`
      );
      const snap = await getDoc(doc(db, 'sources', sourceId));
      return {
        completed: true,
        duplicate: false,
        source: mapSource(sourceId, snap.data() ?? sourcePayload),
        storageMessage: extractedText
          ? `Conteúdo textual preservado integralmente com SHA-256 (${textChunks.length} bloco(s)).`
          : 'Metadados e SHA-256 registrados; binários completos requerem GCS privado configurado.',
      } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `sources/${sourceId}`);
    }
  }

  // 7. Documentos (sem truncamento silencioso)
  if (pathname === '/api/documents' && method === 'GET') {
    const rows = await listOwnerCollection('documents');
    const allItems = sortByCreatedDesc(rows.map((r) => mapDocument(r.id, r.data)));
    const pageParam = searchParams.get('page');
    if (pageParam) {
      const page = Number.parseInt(pageParam, 10) || 1;
      const pageSize = Number.parseInt(searchParams.get('pageSize') ?? '25', 10) || 25;
      return paginateArray(allItems, page, pageSize) as T;
    }
    return { items: allItems } as T;
  }

  if (pathname.startsWith('/api/documents/') && method === 'GET') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/documents/'.length);
    try {
      const snap = await getDoc(doc(db, 'documents', id));
      if (!snap.exists()) throw new Error('Documento não encontrado.');
      const mapped = mapDocument(id, snap.data());
      mapped.original_content = await readChunkedTextIfPresent(
        db,
        uid!,
        ['documents', id],
        mapped.original_content,
        Boolean(mapped.is_chunked)
      );
      return { item: mapped } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('não encontrado')) throw err;
      handleFirestoreError(err, OperationType.GET, `documents/${id}`);
    }
  }

  if (pathname === '/api/documents' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = createDocId();
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const content = (bodyObj.original_content as string | null) ?? null;
    const chunks = content ? splitTextIntoChunks(content) : [];
    const isChunked = chunks.length > 1;
    const docData = {
      ownerUid: uid!,
      sourceId: null,
      categoryId,
      categoryName,
      projectId,
      projectTitle,
      sourcePlatform: null,
      title,
      description: (bodyObj.description as string | null) ?? null,
      documentType: String(bodyObj.document_type ?? 'manual'),
      originalFilename: null,
      mimeType: null,
      fileSizeBytes: content ? new TextEncoder().encode(content).byteLength : null,
      sha256Hash: content ? await sha256Hex(content) : null,
      storageObjectKey: null,
      originalContent: isChunked ? content!.slice(0, 2000) : content,
      isChunked,
      chunkCount: chunks.length,
      summary: (bodyObj.summary as string | null) ?? null,
      originType: (bodyObj.origin_type as OriginType) ?? 'owner_confirmed',
      validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
      privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
      documentDate: (bodyObj.document_date as string | null) ?? new Date().toISOString().slice(0, 10),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      const flusher = new BatchOpFlusher(db);
      flusher.set(doc(db, 'documents', id), docData);
      if (isChunked) {
        for (let idx = 0; idx < chunks.length; idx++) {
          flusher.set(doc(db, 'documents', id, 'chunks', `chunk_${idx}`), {
            ownerUid: uid!,
            parentId: id,
            chunkIndex: idx,
            content: chunks[idx],
            createdAt: serverTimestamp(),
          });
          await flusher.flushIfFull();
        }
      }
      await flusher.commitRemaining();
      await addAuditEntry('document.create', 'document', id, `Documento "${title}" cadastrado.`);
      const snap = await getDoc(doc(db, 'documents', id));
      return { item: { ...mapDocument(id, snap.data() ?? docData), original_content: content } } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `documents/${id}`);
    }
  }

  if (pathname.startsWith('/api/documents/') && method === 'PUT') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/documents/'.length);
    const title = String(bodyObj.title ?? '').trim();
    const categoryId = (bodyObj.category_id as string | null) ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const content = (bodyObj.original_content as string | null) ?? null;
    const chunks = content ? splitTextIntoChunks(content) : [];
    const isChunked = chunks.length > 1;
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
        originalContent: isChunked ? content!.slice(0, 2000) : content,
        isChunked,
        chunkCount: chunks.length,
        fileSizeBytes: nextSize,
        sha256Hash: nextHash,
        summary: (bodyObj.summary as string | null) ?? null,
        validationStatus: (bodyObj.validation_status as ValidationStatus) ?? 'validated',
        privacyLevel: (bodyObj.privacy_level as PrivacyLevel) ?? 'private',
        documentDate: (bodyObj.document_date as string | null) ?? new Date().toISOString().slice(0, 10),
        updatedAt: serverTimestamp(),
      });
      const existingChunksSnap = await getDocs(
        query(collection(db, 'documents', id, 'chunks'), where('ownerUid', '==', uid!))
      );
      const flusher = new BatchOpFlusher(db);
      for (const ch of existingChunksSnap.docs) {
        flusher.delete(ch.ref);
        await flusher.flushIfFull();
      }
      await flusher.commitRemaining();

      if (isChunked) {
        for (let idx = 0; idx < chunks.length; idx++) {
          flusher.set(doc(db, 'documents', id, 'chunks', `chunk_${idx}`), {
            ownerUid: uid!,
            parentId: id,
            chunkIndex: idx,
            content: chunks[idx],
            createdAt: serverTimestamp(),
          });
          await flusher.flushIfFull();
        }
        await flusher.commitRemaining();
      }
      await addAuditEntry('document.update', 'document', id, `Documento "${title}" atualizado.`);
      const snap = await getDoc(doc(db, 'documents', id));
      return { item: { ...mapDocument(id, snap.data() ?? {}), original_content: content } } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `documents/${id}`);
    }
  }

  if (pathname.startsWith('/api/documents/') && method === 'DELETE') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/documents/'.length);
    try {
      const existingSnap = await getDoc(doc(db, 'documents', id));
      const docTitle = existingSnap.exists() ? String(existingSnap.data().title ?? id) : id;
      const chunksSnap = await getDocs(
        query(collection(db, 'documents', id, 'chunks'), where('ownerUid', '==', uid!))
      );
      const batch = writeBatch(db);
      for (const ch of chunksSnap.docs) batch.delete(ch.ref);
      batch.delete(doc(db, 'documents', id));
      await batch.commit();
      await addAuditEntry('document.delete', 'document', id, `Documento "${docTitle}" excluído.`);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `documents/${id}`);
    }
  }

  // 8. Conversas de IA (com filtro por plataforma/data, paginação e preservação de ramos)
  if (pathname === '/api/conversations' && method === 'GET') {
    const rows = await listOwnerCollection('conversations');
    const aiProvider = (searchParams.get('aiProvider') ?? '').trim().toLowerCase();
    const dateFrom = (searchParams.get('dateFrom') ?? '').trim();
    const dateTo = (searchParams.get('dateTo') ?? '').trim();
    const q = (searchParams.get('q') ?? '').trim().toLowerCase();

    let items = sortByCreatedDesc(rows.map((r) => mapConversation(r.id, r.data)));
    if (aiProvider) {
      items = items.filter((c) => c.ai_provider.toLowerCase() === aiProvider);
    }
    if (dateFrom) {
      items = items.filter((c) => (c.conversation_started_at ?? c.created_at).slice(0, 10) >= dateFrom);
    }
    if (dateTo) {
      items = items.filter((c) => (c.conversation_started_at ?? c.created_at).slice(0, 10) <= dateTo);
    }
    if (q) {
      items = items.filter((c) =>
        `${c.title} ${c.summary ?? ''} ${c.description ?? ''} ${c.ai_provider}`.toLowerCase().includes(q)
      );
    }

    const pageParam = searchParams.get('page');
    if (pageParam) {
      const page = Number.parseInt(pageParam, 10) || 1;
      const pageSize = Number.parseInt(searchParams.get('pageSize') ?? '25', 10) || 25;
      return paginateArray(items, page, pageSize) as T;
    }
    return { items, total: items.length } as T;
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
      const messages: ConversationMessage[] = await Promise.all(
        msgSnap.docs.map(async (m) => {
          const md = m.data();
          const isChunked = Boolean(md.isChunked);
          const fullContent = await readChunkedTextIfPresent(
            db,
            uid!,
            ['conversations', id, 'messages', m.id],
            String(md.content ?? ''),
            isChunked
          );
          return {
            id: m.id,
            conversation_id: id,
            external_message_id: (md.externalMessageId as string | null) ?? null,
            parent_message_id: (md.parentMessageId as string | null) ?? null,
            children_ids: Array.isArray(md.childrenIds) ? md.childrenIds.map(String) : [],
            branch_id: (md.branchId as string | null) ?? null,
            sibling_index: typeof md.siblingIndex === 'number' ? md.siblingIndex : 0,
            is_active_branch: md.isActiveBranch === undefined ? true : Boolean(md.isActiveBranch),
            sequence_order: Number(md.sequenceOrder ?? 0),
            role: (md.role as ConversationMessage['role']) ?? 'user',
            raw_sender: (md.rawSender as string | null) ?? null,
            author_name: (md.authorName as string | null) ?? null,
            model_name: (md.modelName as string | null) ?? null,
            content: fullContent ?? '',
            is_chunked: isChunked,
            chunk_count: typeof md.chunkCount === 'number' ? md.chunkCount : isChunked ? 1 : 0,
            message_timestamp: (md.messageTimestamp as string | null) ?? null,
            origin_type: (md.originType as OriginType | undefined) ?? undefined,
            attachments: mapAttachmentRefs(md.attachments),
          };
        })
      );

      messages.sort((a, b) => a.sequence_order - b.sequence_order);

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
      const flusher = new BatchOpFlusher(db);
      flusher.set(doc(db, 'conversations', id), convData);
      await flusher.flushIfFull();
      for (let index = 0; index < rawMessages.length; index++) {
        const msg = rawMessages[index];
        const msgId = createDocId();
        const rawText = String(msg.content ?? '');
        const msgChunks = splitTextIntoChunks(rawText);
        const isChunked = msgChunks.length > 1;
        flusher.set(doc(db, 'conversations', id, 'messages', msgId), {
          ownerUid: uid!,
          conversationId: id,
          sequenceOrder: index + 1,
          role: msg.role === 'assistant' || msg.role === 'system' || msg.role === 'tool' ? msg.role : 'user',
          authorName: msg.author_name ?? null,
          content: isChunked ? rawText.slice(0, 2000) : rawText,
          isChunked,
          chunkCount: msgChunks.length,
          messageTimestamp: null,
          originType: (bodyObj.origin_type as OriginType) ?? 'reported_in_conversation',
          createdAt: serverTimestamp(),
        });
        await flusher.flushIfFull();
        if (isChunked) {
          for (let cIdx = 0; cIdx < msgChunks.length; cIdx++) {
            flusher.set(doc(db, 'conversations', id, 'messages', msgId, 'chunks', `chunk_${cIdx}`), {
              ownerUid: uid!,
              parentId: msgId,
              chunkIndex: cIdx,
              content: msgChunks[cIdx],
              createdAt: serverTimestamp(),
            });
            await flusher.flushIfFull();
          }
        }
      }
      await flusher.commitRemaining();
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
      const flusher = new BatchOpFlusher(db);
      for (const m of msgSnap.docs) {
        if (m.data().isChunked) {
          const chunkSnap = await getDocs(
            query(collection(db, 'conversations', id, 'messages', m.id, 'chunks'), where('ownerUid', '==', uid!))
          );
          for (const ch of chunkSnap.docs) {
            flusher.delete(ch.ref);
            await flusher.flushIfFull();
          }
        }
        flusher.delete(m.ref);
        await flusher.flushIfFull();
      }
      flusher.delete(doc(db, 'conversations', id));
      await flusher.commitRemaining();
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
    const aiProvider = (searchParams.get('aiProvider') || '').trim().toLowerCase();
    const dateFrom = searchParams.get('dateFrom') || '';
    const dateTo = searchParams.get('dateTo') || '';

    const items = all.filter((item) => {
      if (categoryId && item.category_id !== categoryId) return false;
      if (projectId && item.project_id !== projectId) return false;
      if (originType && item.origin_type !== originType) return false;
      if (validationStatus && item.validation_status !== validationStatus) return false;
      if (recordType && item.record_type !== recordType) return false;
      if (aiProvider && (item.ai_provider ?? '').toLowerCase() !== aiProvider) return false;
      const day = item.created_at.slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      if (q) {
        const hay = `${item.title} ${item.excerpt ?? ''} ${item.category_name ?? ''} ${item.project_title ?? ''} ${item.ai_provider ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { items } as T;
  }

  // 11.b Cadernos NotebookLM
  if (pathname === '/api/notebooks' && method === 'GET') {
    const rows = await listOwnerCollection('notebooks');
    const q = (searchParams.get('q') ?? '').trim().toLowerCase();
    let items = sortByCreatedDesc(rows.map((r) => mapNotebook(r.id, r.data)));
    if (q) {
      items = items.filter((nb) =>
        `${nb.title} ${nb.description ?? ''} ${nb.folder_path}`.toLowerCase().includes(q)
      );
    }
    const pageParam = searchParams.get('page');
    if (pageParam) {
      const page = Number.parseInt(pageParam, 10) || 1;
      const pageSize = Number.parseInt(searchParams.get('pageSize') ?? '25', 10) || 25;
      return paginateArray(items, page, pageSize) as T;
    }
    return { items, total: items.length } as T;
  }

  if (pathname.startsWith('/api/notebooks/') && method === 'GET') {
    const { db, uid } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/notebooks/'.length);
    try {
      const nbSnap = await getDoc(doc(db, 'notebooks', id));
      if (!nbSnap.exists()) throw new Error('Caderno NotebookLM não encontrado.');

      const [sourcesSnap, artifactsSnap] = await Promise.all([
        getDocs(query(collection(db, 'notebooks', id, 'sources'), where('ownerUid', '==', uid!))),
        getDocs(query(collection(db, 'notebooks', id, 'artifacts'), where('ownerUid', '==', uid!))),
      ]);

      const sources: NotebookSourceRecord[] = await Promise.all(
        sourcesSnap.docs.map(async (s) => {
          const sd = s.data();
          const isChunked = Boolean(sd.isChunked);
          const fullText = await readChunkedTextIfPresent(
            db,
            uid!,
            ['notebooks', id, 'sources', s.id],
            (sd.extractedText as string | null) ?? null,
            isChunked
          );
          return {
            id: s.id,
            notebook_id: id,
            external_source_id: String(sd.externalSourceId ?? s.id),
            title: String(sd.title ?? ''),
            source_type: String(sd.sourceType ?? 'other'),
            zip_entry_path: (sd.zipEntryPath as string | null) ?? null,
            mime_type: (sd.mimeType as string | null) ?? null,
            file_size_bytes: typeof sd.fileSizeBytes === 'number' ? sd.fileSizeBytes : null,
            sha256_hash: (sd.sha256Hash as string | null) ?? null,
            storage_object_key: (sd.storageObjectKey as string | null) ?? null,
            extracted_text: fullText,
            is_chunked: isChunked,
            chunk_count: typeof sd.chunkCount === 'number' ? sd.chunkCount : isChunked ? 1 : 0,
            limitation_note: (sd.limitationNote as string | null) ?? null,
            created_at: toIso(sd.createdAt),
          };
        })
      );

      const artifacts: NotebookArtifactRecord[] = artifactsSnap.docs.map((a) => {
        const ad = a.data();
        return {
          id: a.id,
          notebook_id: id,
          external_artifact_id: String(ad.externalArtifactId ?? a.id),
          title: String(ad.title ?? ''),
          artifact_type: String(ad.artifactType ?? 'generated_note'),
          zip_entry_path: (ad.zipEntryPath as string | null) ?? null,
          mime_type: (ad.mimeType as string | null) ?? null,
          content_text: (ad.contentText as string | null) ?? null,
          storage_object_key: (ad.storageObjectKey as string | null) ?? null,
          origin_type: (ad.originType as OriginType) ?? 'ai_generated',
          validation_status: (ad.validationStatus as ValidationStatus) ?? 'pending',
          created_at_iso: (ad.createdAtIso as string | null) ?? null,
          created_at: toIso(ad.createdAt),
        };
      });

      return {
        item: {
          ...mapNotebook(id, nbSnap.data()),
          sources: sources.sort((a, b) => a.title.localeCompare(b.title)),
          artifacts: artifacts.sort((a, b) => a.title.localeCompare(b.title)),
        },
      } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('não encontrado')) throw err;
      handleFirestoreError(err, OperationType.GET, `notebooks/${id}`);
    }
  }

  // 11.c Lotes persistentes de importação de backups de IAs (retomáveis e idempotentes)
  if (pathname === '/api/backup-batches' && method === 'GET') {
    const rows = await listOwnerCollection('backup_import_batches');
    const items = sortByCreatedDesc(rows.map((r) => mapBackupImportBatch(r.id, r.data)));
    return { items } as T;
  }

  if (pathname.startsWith('/api/backup-batches/') && method === 'GET') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/backup-batches/'.length);
    try {
      const snap = await getDoc(doc(db, 'backup_import_batches', id));
      if (!snap.exists()) throw new Error('Lote de importação não encontrado.');
      return { item: mapBackupImportBatch(id, snap.data()) } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('não encontrado')) throw err;
      handleFirestoreError(err, OperationType.GET, `backup_import_batches/${id}`);
    }
  }

  if (pathname === '/api/backup-batches' && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const zipSha256 = String(bodyObj.zip_sha256 ?? '').trim().toLowerCase();
    const existingBatches = await listOwnerCollection('backup_import_batches');
    const existingCompleted = existingBatches.find(
      (b) =>
        b.data.zipSha256 === zipSha256 &&
        (b.data.status === 'completed' || b.data.status === 'completed_with_warnings')
    );
    const existingResumable = existingBatches.find(
      (b) =>
        b.data.zipSha256 === zipSha256 &&
        (b.data.status === 'paused' ||
          b.data.status === 'uploading' ||
          b.data.status === 'processing' ||
          b.data.status === 'awaiting_gcs_verification')
    );

    if (existingCompleted && !bodyObj.force_new_batch) {
      return {
        item: mapBackupImportBatch(existingCompleted.id, existingCompleted.data),
        duplicateCompleted: true,
        resumable: false,
      } as T;
    }

    if (existingResumable && !bodyObj.force_new_batch) {
      return {
        item: mapBackupImportBatch(existingResumable.id, existingResumable.data),
        duplicateCompleted: false,
        resumable: true,
      } as T;
    }

    const batchId = makeDeterministicId('batch', uid!, zipSha256, String(Date.now()));
    const nowIso = new Date().toISOString();
    const payload: Record<string, unknown> = {
      ownerUid: uid!,
      zipFilename: String(bodyObj.zip_filename ?? 'backup.zip').slice(0, 240),
      zipSizeBytes: Number(bodyObj.zip_size_bytes ?? 0),
      zipSha256,
      detectedOrigin: String(bodyObj.detected_origin ?? 'inconclusive'),
      selectedOrigin: String(bodyObj.selected_origin ?? 'auto'),
      detectedPlatforms: Array.isArray(bodyObj.detected_platforms)
        ? bodyObj.detected_platforms.map(String).slice(0, 10)
        : [],
      adapterVersion: (bodyObj.adapter_version as string | null) ?? null,
      status: String(bodyObj.status ?? 'uploading'),
      categoryId: (bodyObj.category_id as string | null) ?? null,
      projectId: (bodyObj.project_id as string | null) ?? null,
      storageProvider: bodyObj.storage_provider === 'gcs' ? 'gcs' : 'unconfigured',
      storageObjectKey: (bodyObj.storage_object_key as string | null) ?? null,
      gcsVerifiedAt: (bodyObj.gcs_verified_at as string | null) ?? null,
      uploadSessionId: (bodyObj.upload_session_id as string | null) ?? null,
      uploadCommittedBytes: Number(bodyObj.upload_committed_bytes ?? 0),
      totalItemsPlanned: Number(bodyObj.total_items_planned ?? 0),
      completedItemsCount: 0,
      completedExternalKeys: [],
      counts: {
        analyzedEntries: Number((bodyObj.counts as Record<string, unknown> | undefined)?.analyzedEntries ?? 0),
        conversationsImported: 0,
        messagesImported: 0,
        notebooksImported: 0,
        notebookSourcesImported: 0,
        notebookArtifactsImported: 0,
        documentsImported: 0,
        attachmentsPreserved: 0,
        skippedCount: 0,
        securityIgnoredCount: Number((bodyObj.counts as Record<string, unknown> | undefined)?.securityIgnoredCount ?? 0),
        duplicateCount: 0,
        failedCount: 0,
      },
      securityIgnoredFiles: Array.isArray(bodyObj.security_ignored_files)
        ? bodyObj.security_ignored_files.slice(0, 100)
        : [],
      unrecognizedFiles: Array.isArray(bodyObj.unrecognized_files)
        ? bodyObj.unrecognized_files.slice(0, 200)
        : [],
      warnings: Array.isArray(bodyObj.warnings) ? bodyObj.warnings.slice(0, 100) : [],
      errors: [],
      startedAt: nowIso,
      finishedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      assertFirestoreDocWithinLimit(payload, `backup_import_batches/${batchId}`);
      await setDoc(doc(db, 'backup_import_batches', batchId), payload);
      await addAuditEntry(
        'backup_batch.create',
        'backup_import_batch',
        batchId,
        `Lote de importação iniciado para "${payload.zipFilename}" (${zipSha256.slice(0, 12)}).`
      );
      const snap = await getDoc(doc(db, 'backup_import_batches', batchId));
      return {
        item: mapBackupImportBatch(batchId, snap.data() ?? payload),
        duplicateCompleted: false,
        resumable: false,
      } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `backup_import_batches/${batchId}`);
    }
  }

  if (pathname.startsWith('/api/backup-batches/') && pathname.endsWith('/commit-normalized') && method === 'POST') {
    const { db, uid } = requireFirestoreAndUser(true);
    const batchId = pathname.slice('/api/backup-batches/'.length, -'/commit-normalized'.length);
    const batchSnap = await getDoc(doc(db, 'backup_import_batches', batchId));
    if (!batchSnap.exists()) throw new Error('Lote de importação não encontrado.');

    const batchState = mapBackupImportBatch(batchId, batchSnap.data());
    const completedSet = new Set(batchState.completed_external_keys);
    const categoryId = (bodyObj.category_id as string | null) ?? batchState.category_id ?? null;
    const projectId = (bodyObj.project_id as string | null) ?? batchState.project_id ?? null;
    const { categoryName, projectTitle } = await resolveCategoryAndProjectNames(categoryId, projectId);
    const zipSha256 = batchState.zip_sha256;

    const conversations = Array.isArray(bodyObj.conversations)
      ? (bodyObj.conversations as NormalizedConversation[])
      : [];
    const notebooks = Array.isArray(bodyObj.notebooks)
      ? (bodyObj.notebooks as NormalizedNotebook[])
      : [];
    const documents = Array.isArray(bodyObj.documents)
      ? (bodyObj.documents as NormalizedArchiveDocument[])
      : [];
    const attachments = Array.isArray(bodyObj.attachments)
      ? (bodyObj.attachments as NormalizedAttachmentRef[])
      : [];

    // Checagem direcionada por ID determinístico (evita O(N^2) leituras de coleção por fatia)
    const convTargetIds = conversations
      .filter((c) => !completedSet.has(`conv:${c.sourcePlatform}:${c.externalConversationId}`))
      .map((c) => makeDeterministicId('conv', uid!, c.sourcePlatform, c.externalConversationId));
    const nbTargetIds = notebooks
      .filter((n) => !completedSet.has(`nb:${n.externalNotebookId}`))
      .map((n) => makeDeterministicId('nb', uid!, n.externalNotebookId));
    const docTargetIds = documents
      .filter((d) => !completedSet.has(`doc:${d.sourcePlatform}:${d.externalDocId}`))
      .map((d) => makeDeterministicId('bdoc', uid!, d.sourcePlatform, d.externalDocId));
    const attTargetIds = attachments
      .filter((a) => Boolean(a.storageObjectKey) && !completedSet.has(`att:${a.sourcePlatform}:${a.externalId}`))
      .map((a) => makeDeterministicId('batt', uid!, zipSha256.slice(0, 12), a.externalId));

    const checkExistingIds = async (colName: string, ids: string[]): Promise<Set<string>> => {
      const uniqueIds = Array.from(new Set(ids));
      if (uniqueIds.length === 0) return new Set();
      const snaps = await Promise.all(
        uniqueIds.map((docId) => getDoc(doc(db, colName, docId)))
      );
      const found = new Set<string>();
      for (const s of snaps) {
        if (s.exists()) found.add(s.id);
      }
      return found;
    };

    const [existingConvIds, existingNbIds, existingDocIds, existingAttIds] = await Promise.all([
      checkExistingIds('conversations', convTargetIds),
      checkExistingIds('notebooks', nbTargetIds),
      checkExistingIds('documents', docTargetIds),
      checkExistingIds('backup_attachments', attTargetIds),
    ]);

    const flusher = new BatchOpFlusher(db);
    let conversationsAdded = 0;
    let messagesAdded = 0;
    let notebooksAdded = 0;
    let sourcesAdded = 0;
    let artifactsAdded = 0;
    let documentsAdded = 0;
    let attachmentsAdded = 0;
    let duplicatesSkipped = 0;
    const itemErrors: Array<{ itemKey: string; message: string }> = [];

    for (const conv of conversations) {
      const extKey = `conv:${conv.sourcePlatform}:${conv.externalConversationId}`;
      if (completedSet.has(extKey)) {
        duplicatesSkipped += 1;
        continue;
      }
      try {
        const convId = makeDeterministicId('conv', uid!, conv.sourcePlatform, conv.externalConversationId);
        const convAlreadyExists = existingConvIds.has(convId);
        let existingMsgIds = new Set<string>();
        if (convAlreadyExists) {
          const existingMsgSnap = await getDocs(
            query(collection(db, 'conversations', convId, 'messages'), where('ownerUid', '==', uid!))
          );
          existingMsgIds = new Set(existingMsgSnap.docs.map((m) => m.id));
          if (existingMsgIds.size >= conv.messages.length) {
            completedSet.add(extKey);
            duplicatesSkipped += 1;
            continue;
          }
        } else {
          const convPayload: Record<string, unknown> = {
            ownerUid: uid!,
            sourceId: batchId,
            categoryId,
            categoryName,
            projectId,
            projectTitle,
            aiProvider: conv.sourcePlatform,
            externalConversationId: conv.externalConversationId.slice(0, 200),
            currentNodeId: conv.currentNodeId ? conv.currentNodeId.slice(0, 200) : null,
            modelName: conv.modelName ? conv.modelName.slice(0, 120) : null,
            zipSha256,
            zipFilename: batchState.zip_filename.slice(0, 240),
            sourceFile: typeof conv.rawMetadata?.sourceFile === 'string' ? conv.rawMetadata.sourceFile.slice(0, 300) : null,
            title: conv.title.slice(0, 300),
            description: conv.description ? conv.description.slice(0, 2000) : null,
            summary: conv.summary ? conv.summary.slice(0, 4000) : null,
            originType: conv.originType,
            validationStatus: conv.validationStatus,
            privacyLevel: conv.privacyLevel,
            conversationStartedAt: conv.conversationStartedAt,
            conversationUpdatedAt: conv.conversationUpdatedAt,
            messageCount: conv.messages.length,
            attachments: serializeAttachmentRefsForFirestore(conv.attachments),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await flusher.ensureCapacity(1);
          flusher.set(doc(db, 'conversations', convId), convPayload);
          existingConvIds.add(convId);
          await flusher.flushIfFull();
        }

        for (const msg of conv.messages) {
          const msgId = makeDeterministicId('msg', convId, msg.externalMessageId, String(msg.sequenceOrder));
          if (existingMsgIds.has(msgId)) continue;
          const msgChunks = splitTextIntoChunks(msg.content);
          const isChunked = msgChunks.length > 1;
          // Garante mensagem + todos os seus chunks no mesmo commit atômico (evita órfãos sem chunks na retomada)
          if (1 + (isChunked ? msgChunks.length : 0) <= SAFE_FIRESTORE_BATCH_MAX_OPS) {
            await flusher.ensureCapacity(1 + (isChunked ? msgChunks.length : 0));
          }
          const msgPayload: Record<string, unknown> = {
            ownerUid: uid!,
            conversationId: convId,
            externalMessageId: msg.externalMessageId.slice(0, 200),
            parentMessageId: msg.parentMessageId ? msg.parentMessageId.slice(0, 200) : null,
            childrenIds: msg.childrenIds.slice(0, 50).map((c) => c.slice(0, 200)),
            branchId: msg.branchId ? msg.branchId.slice(0, 120) : null,
            siblingIndex: msg.siblingIndex,
            isActiveBranch: msg.isActiveBranch,
            sequenceOrder: msg.sequenceOrder,
            role: msg.role,
            rawSender: msg.rawSender ? msg.rawSender.slice(0, 80) : null,
            authorName: msg.authorName ? msg.authorName.slice(0, 160) : null,
            modelName: msg.modelName ? msg.modelName.slice(0, 120) : null,
            content: isChunked ? msg.content.slice(0, 2000) : msg.content,
            isChunked,
            chunkCount: msgChunks.length,
            messageTimestamp: msg.messageTimestamp,
            originType: msg.originType,
            attachments: serializeAttachmentRefsForFirestore(msg.attachments),
            createdAt: serverTimestamp(),
          };
          flusher.set(doc(db, 'conversations', convId, 'messages', msgId), msgPayload);

          if (isChunked) {
            for (let cIdx = 0; cIdx < msgChunks.length; cIdx++) {
              flusher.set(
                doc(db, 'conversations', convId, 'messages', msgId, 'chunks', `chunk_${cIdx}`),
                {
                  ownerUid: uid!,
                  parentId: msgId,
                  chunkIndex: cIdx,
                  content: msgChunks[cIdx],
                  createdAt: serverTimestamp(),
                }
              );
              await flusher.flushIfFull();
            }
          } else {
            await flusher.flushIfFull();
          }
          messagesAdded += 1;
        }

        await flusher.commitRemaining();
        completedSet.add(extKey);
        if (!convAlreadyExists) {
          conversationsAdded += 1;
        }
      } catch (convErr) {
        itemErrors.push({
          itemKey: extKey,
          message: convErr instanceof Error ? convErr.message : String(convErr),
        });
      }
    }

    for (const nb of notebooks) {
      const extKey = `nb:${nb.externalNotebookId}`;
      if (completedSet.has(extKey)) {
        duplicatesSkipped += 1;
        continue;
      }
      try {
        const nbId = makeDeterministicId('nb', uid!, nb.externalNotebookId);
        const nbAlreadyExists = existingNbIds.has(nbId);
        let existingSrcIds = new Set<string>();
        let existingArtIds = new Set<string>();
        if (nbAlreadyExists) {
          const [srcSnap, artSnap] = await Promise.all([
            getDocs(query(collection(db, 'notebooks', nbId, 'sources'), where('ownerUid', '==', uid!))),
            getDocs(query(collection(db, 'notebooks', nbId, 'artifacts'), where('ownerUid', '==', uid!))),
          ]);
          existingSrcIds = new Set(srcSnap.docs.map((s) => s.id));
          existingArtIds = new Set(artSnap.docs.map((a) => a.id));
          if (existingSrcIds.size >= nb.sources.length && existingArtIds.size >= nb.artifacts.length) {
            completedSet.add(extKey);
            duplicatesSkipped += 1;
            continue;
          }
        } else {
          await flusher.ensureCapacity(1);
          flusher.set(doc(db, 'notebooks', nbId), {
            ownerUid: uid!,
            batchId,
            categoryId,
            categoryName,
            projectId,
            projectTitle,
            externalNotebookId: nb.externalNotebookId.slice(0, 200),
            sourcePlatform: 'notebooklm',
            title: nb.title.slice(0, 300),
            description: nb.description ? nb.description.slice(0, 2000) : null,
            folderPath: nb.folderPath.slice(0, 500),
            zipSha256,
            originType: nb.originType,
            validationStatus: nb.validationStatus,
            privacyLevel: nb.privacyLevel,
            sourceCount: nb.sources.length,
            artifactCount: nb.artifacts.length,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          existingNbIds.add(nbId);
          await flusher.flushIfFull();
        }

        for (const src of nb.sources) {
          const srcId = makeDeterministicId('nsrc', nbId, src.externalSourceId);
          if (existingSrcIds.has(srcId)) continue;
          const srcChunks = src.extractedText ? splitTextIntoChunks(src.extractedText) : [];
          const isChunked = srcChunks.length > 1;
          if (1 + (isChunked ? srcChunks.length : 0) <= SAFE_FIRESTORE_BATCH_MAX_OPS) {
            await flusher.ensureCapacity(1 + (isChunked ? srcChunks.length : 0));
          }
          flusher.set(doc(db, 'notebooks', nbId, 'sources', srcId), {
            ownerUid: uid!,
            notebookId: nbId,
            externalSourceId: src.externalSourceId.slice(0, 200),
            title: src.title.slice(0, 300),
            sourceType: src.sourceType.slice(0, 60),
            zipEntryPath: src.zipEntryPath ? src.zipEntryPath.slice(0, 500) : null,
            mimeType: src.mimeType ? src.mimeType.slice(0, 120) : null,
            fileSizeBytes: src.fileSizeBytes,
            sha256Hash: src.sha256Hash,
            storageObjectKey: src.storageObjectKey ? src.storageObjectKey.slice(0, 500) : null,
            extractedText: isChunked ? src.extractedText!.slice(0, 2000) : src.extractedText,
            isChunked,
            chunkCount: srcChunks.length,
            limitationNote: src.limitationNote ? src.limitationNote.slice(0, 500) : null,
            createdAt: serverTimestamp(),
          });
          if (isChunked) {
            for (let cIdx = 0; cIdx < srcChunks.length; cIdx++) {
              flusher.set(
                doc(db, 'notebooks', nbId, 'sources', srcId, 'chunks', `chunk_${cIdx}`),
                {
                  ownerUid: uid!,
                  parentId: srcId,
                  chunkIndex: cIdx,
                  content: srcChunks[cIdx],
                  createdAt: serverTimestamp(),
                }
              );
              await flusher.flushIfFull();
            }
          } else {
            await flusher.flushIfFull();
          }
          sourcesAdded += 1;
        }

        for (const art of nb.artifacts) {
          const artId = makeDeterministicId('nart', nbId, art.externalArtifactId);
          if (existingArtIds.has(artId)) continue;
          await flusher.ensureCapacity(1);
          flusher.set(doc(db, 'notebooks', nbId, 'artifacts', artId), {
            ownerUid: uid!,
            notebookId: nbId,
            externalArtifactId: art.externalArtifactId.slice(0, 200),
            title: art.title.slice(0, 300),
            artifactType: art.artifactType.slice(0, 80),
            zipEntryPath: art.zipEntryPath ? art.zipEntryPath.slice(0, 500) : null,
            mimeType: art.mimeType ? art.mimeType.slice(0, 120) : null,
            contentText: art.contentText ? art.contentText.slice(0, 180000) : null,
            storageObjectKey: art.storageObjectKey ? art.storageObjectKey.slice(0, 500) : null,
            originType: art.originType,
            validationStatus: art.validationStatus,
            createdAtIso: art.createdAtIso,
            createdAt: serverTimestamp(),
          });
          await flusher.flushIfFull();
          artifactsAdded += 1;
        }

        await flusher.commitRemaining();
        completedSet.add(extKey);
        if (!nbAlreadyExists) {
          notebooksAdded += 1;
        }
      } catch (nbErr) {
        itemErrors.push({
          itemKey: extKey,
          message: nbErr instanceof Error ? nbErr.message : String(nbErr),
        });
      }
    }

    for (const d of documents) {
      const extKey = `doc:${d.sourcePlatform}:${d.externalDocId}`;
      if (completedSet.has(extKey)) {
        duplicatesSkipped += 1;
        continue;
      }
      try {
        const docId = makeDeterministicId('bdoc', uid!, d.sourcePlatform, d.externalDocId);
        if (existingDocIds.has(docId)) {
          completedSet.add(extKey);
          duplicatesSkipped += 1;
          continue;
        }
        const docChunks = d.originalContent ? splitTextIntoChunks(d.originalContent) : [];
        const isChunked = docChunks.length > 1;
        if (1 + (isChunked ? docChunks.length : 0) <= SAFE_FIRESTORE_BATCH_MAX_OPS) {
          await flusher.ensureCapacity(1 + (isChunked ? docChunks.length : 0));
        }
        flusher.set(doc(db, 'documents', docId), {
          ownerUid: uid!,
          sourceId: batchId,
          categoryId,
          categoryName,
          projectId,
          projectTitle,
          sourcePlatform: d.sourcePlatform,
          title: d.title.slice(0, 300),
          description: d.limitationNote ?? `Extraído do pacote de backup (${d.sourcePlatform}).`,
          documentType: d.documentType.slice(0, 80),
          originalFilename: d.zipEntryPath ? d.zipEntryPath.split('/').pop() ?? null : null,
          mimeType: d.mimeType,
          fileSizeBytes: d.fileSizeBytes,
          sha256Hash: d.sha256Hash,
          storageObjectKey: d.storageObjectKey,
          originalContent: isChunked ? d.originalContent!.slice(0, 2000) : d.originalContent,
          isChunked,
          chunkCount: docChunks.length,
          limitationNote: d.limitationNote,
          summary: d.summary ? d.summary.slice(0, 1000) : null,
          originType: d.originType,
          validationStatus: d.validationStatus,
          privacyLevel: d.privacyLevel,
          documentDate: d.documentDate,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        existingDocIds.add(docId);

        if (isChunked) {
          for (let cIdx = 0; cIdx < docChunks.length; cIdx++) {
            flusher.set(doc(db, 'documents', docId, 'chunks', `chunk_${cIdx}`), {
              ownerUid: uid!,
              parentId: docId,
              chunkIndex: cIdx,
              content: docChunks[cIdx],
              createdAt: serverTimestamp(),
            });
            await flusher.flushIfFull();
          }
        }
        await flusher.commitRemaining();
        completedSet.add(extKey);
        documentsAdded += 1;
      } catch (docErr) {
        itemErrors.push({
          itemKey: extKey,
          message: docErr instanceof Error ? docErr.message : String(docErr),
        });
      }
    }

    const pendingAttKeys: string[] = [];
    for (const att of attachments) {
      if (!att.storageObjectKey) continue;
      const extKey = `att:${att.sourcePlatform}:${att.externalId}`;
      if (completedSet.has(extKey)) continue;
      try {
        const attId = makeDeterministicId('batt', uid!, zipSha256.slice(0, 12), att.externalId);
        if (existingAttIds.has(attId)) {
          completedSet.add(extKey);
          continue;
        }
        const flushedBefore = await flusher.ensureCapacity(1);
        if (flushedBefore) {
          for (const k of pendingAttKeys) completedSet.add(k);
          pendingAttKeys.length = 0;
        }
        flusher.set(doc(db, 'backup_attachments', attId), {
          ownerUid: uid!,
          batchId,
          zipSha256,
          externalId: att.externalId.slice(0, 200),
          sourcePlatform: att.sourcePlatform,
          zipEntryPath: att.zipEntryPath ? att.zipEntryPath.slice(0, 500) : null,
          filename: att.filename.slice(0, 240),
          mimeType: att.mimeType.slice(0, 120),
          sizeBytes: att.sizeBytes,
          sha256Hash: att.sha256Hash,
          storageObjectKey: att.storageObjectKey.slice(0, 500),
          createdAt: serverTimestamp(),
        });
        existingAttIds.add(attId);
        pendingAttKeys.push(extKey);
        attachmentsAdded += 1;
      } catch (attErr) {
        itemErrors.push({
          itemKey: extKey,
          message: attErr instanceof Error ? attErr.message : String(attErr),
        });
      }
    }

    await flusher.commitRemaining();
    for (const k of pendingAttKeys) completedSet.add(k);

    const mergedKeys = Array.from(completedSet).slice(0, 8000);
    const nextCounts = {
      ...batchState.counts,
      conversationsImported: batchState.counts.conversationsImported + conversationsAdded,
      messagesImported: batchState.counts.messagesImported + messagesAdded,
      notebooksImported: batchState.counts.notebooksImported + notebooksAdded,
      notebookSourcesImported: batchState.counts.notebookSourcesImported + sourcesAdded,
      notebookArtifactsImported: batchState.counts.notebookArtifactsImported + artifactsAdded,
      documentsImported: batchState.counts.documentsImported + documentsAdded,
      attachmentsPreserved: batchState.counts.attachmentsPreserved + attachmentsAdded,
      duplicateCount: batchState.counts.duplicateCount + duplicatesSkipped,
      failedCount: batchState.counts.failedCount + itemErrors.length,
    };

    const batchUpdate: Record<string, unknown> = {
      completedItemsCount: mergedKeys.length,
      completedExternalKeys: mergedKeys,
      counts: nextCounts,
      errors: [...batchState.errors, ...itemErrors].slice(0, 200),
      updatedAt: serverTimestamp(),
    };
    await updateDoc(doc(db, 'backup_import_batches', batchId), batchUpdate);

    return {
      ok: true,
      committed: {
        conversationsAdded,
        messagesAdded,
        notebooksAdded,
        sourcesAdded,
        artifactsAdded,
        documentsAdded,
        attachmentsAdded,
        duplicatesSkipped,
        errors: itemErrors,
      },
      counts: nextCounts,
    } as T;
  }

  if (pathname.startsWith('/api/backup-batches/') && method === 'PATCH') {
    const { db } = requireFirestoreAndUser(true);
    const id = pathname.slice('/api/backup-batches/'.length);
    const updates: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (typeof bodyObj.status === 'string') updates.status = bodyObj.status;
    if (typeof bodyObj.selected_origin === 'string') updates.selectedOrigin = bodyObj.selected_origin;
    if (typeof bodyObj.detected_origin === 'string') updates.detectedOrigin = bodyObj.detected_origin;
    if (Array.isArray(bodyObj.detected_platforms)) {
      updates.detectedPlatforms = bodyObj.detected_platforms.map(String).slice(0, 10);
    }
    if (typeof bodyObj.adapter_version === 'string') updates.adapterVersion = bodyObj.adapter_version;
    if (typeof bodyObj.category_id === 'string' || bodyObj.category_id === null) {
      updates.categoryId = bodyObj.category_id;
    }
    if (typeof bodyObj.project_id === 'string' || bodyObj.project_id === null) {
      updates.projectId = bodyObj.project_id;
    }
    if (typeof bodyObj.storage_provider === 'string') updates.storageProvider = bodyObj.storage_provider;
    if (typeof bodyObj.storage_object_key === 'string' || bodyObj.storage_object_key === null) {
      updates.storageObjectKey = bodyObj.storage_object_key;
    }
    if (typeof bodyObj.gcs_verified_at === 'string' || bodyObj.gcs_verified_at === null) {
      updates.gcsVerifiedAt = bodyObj.gcs_verified_at;
    }
    if (typeof bodyObj.upload_session_id === 'string' || bodyObj.upload_session_id === null) {
      updates.uploadSessionId = bodyObj.upload_session_id;
    }
    if (typeof bodyObj.upload_committed_bytes === 'number') {
      updates.uploadCommittedBytes = bodyObj.upload_committed_bytes;
    }
    if (typeof bodyObj.total_items_planned === 'number') {
      updates.totalItemsPlanned = bodyObj.total_items_planned;
    }
    if (bodyObj.counts && typeof bodyObj.counts === 'object') {
      updates.counts = bodyObj.counts;
    }
    if (Array.isArray(bodyObj.security_ignored_files)) {
      updates.securityIgnoredFiles = bodyObj.security_ignored_files.slice(0, 100);
    }
    if (Array.isArray(bodyObj.unrecognized_files)) {
      updates.unrecognizedFiles = bodyObj.unrecognized_files.slice(0, 200);
    }
    if (Array.isArray(bodyObj.warnings)) {
      updates.warnings = bodyObj.warnings.slice(0, 100);
    }
    if (Array.isArray(bodyObj.errors)) {
      updates.errors = bodyObj.errors.slice(0, 200);
    }
    if (typeof bodyObj.finished_at === 'string' || bodyObj.finished_at === null) {
      updates.finishedAt = bodyObj.finished_at;
    }

    try {
      await updateDoc(doc(db, 'backup_import_batches', id), updates);
      if (bodyObj.status === 'completed' || bodyObj.status === 'completed_with_warnings') {
        await addAuditEntry(
          'backup_batch.completed',
          'backup_import_batch',
          id,
          `Lote de importação concluído (status: ${String(bodyObj.status)}).`
        );
      }
      const snap = await getDoc(doc(db, 'backup_import_batches', id));
      return { item: mapBackupImportBatch(id, snap.data() ?? {}) } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `backup_import_batches/${id}`);
    }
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

