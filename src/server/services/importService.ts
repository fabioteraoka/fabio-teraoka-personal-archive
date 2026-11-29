import type { SourceKind, SourceRecord } from '../../types/archive.ts';
import { recordAuditLog } from '../repositories/auditRepository.ts';
import {
  createDocument,
  createSource,
  findSourceBySha256,
  updateSourcePipeline,
} from '../repositories/sourceDocumentRepository.ts';
import { getStorageService, type IStorageService } from '../storage/StorageService.ts';

export interface ImporterDescriptor {
  kind: SourceKind;
  label: string;
  acceptedExtensions: string[];
  readyForAutoParse: boolean;
  notes: string;
}

export const IMPORTER_REGISTRY: ImporterDescriptor[] = [
  {
    kind: 'chatgpt_zip',
    label: 'ZIP do ChatGPT',
    acceptedExtensions: ['.zip'],
    readyForAutoParse: true,
    notes: 'Importa conversas com ramificações (mapping), anexos e metadados, preservando o ZIP original no GCS.',
  },
  {
    kind: 'google_takeout',
    label: 'Google Takeout (Gemini e NotebookLM)',
    acceptedExtensions: ['.zip'],
    readyForAutoParse: true,
    notes: 'Separa conversas Gemini de cadernos NotebookLM (fontes e artefatos), preservando o ZIP original no GCS.',
  },
  {
    kind: 'grok_export',
    label: 'Exportação do Grok',
    acceptedExtensions: ['.zip'],
    readyForAutoParse: true,
    notes: 'Importa conversas, árvores de respostas, assets e postagens de mídia, bloqueando arquivos de autenticação/faturamento.',
  },
  {
    kind: 'pdf',
    label: 'Documento PDF',
    acceptedExtensions: ['.pdf'],
    readyForAutoParse: false,
    notes: 'Armazena referência e hash do documento PDF para catalogação e extração futura.',
  },
  {
    kind: 'docx',
    label: 'Documento DOCX',
    acceptedExtensions: ['.docx'],
    readyForAutoParse: false,
    notes: 'Preserva documento Word original e vincula a projetos e categorias.',
  },
  {
    kind: 'xlsx',
    label: 'Planilha XLSX',
    acceptedExtensions: ['.xlsx', '.csv'],
    readyForAutoParse: false,
    notes: 'Preserva planilhas originais com rastreabilidade de origem.',
  },
  {
    kind: 'txt',
    label: 'Texto TXT',
    acceptedExtensions: ['.txt'],
    readyForAutoParse: true,
    notes: 'Texto simples validado, preservado no GCS e indexado para busca.',
  },
  {
    kind: 'markdown',
    label: 'Markdown',
    acceptedExtensions: ['.md', '.markdown'],
    readyForAutoParse: true,
    notes: 'Documento Markdown preservado no GCS com leitura segura do texto original.',
  },
  {
    kind: 'image',
    label: 'Imagem',
    acceptedExtensions: ['.png', '.jpg', '.jpeg', '.webp'],
    readyForAutoParse: false,
    notes: 'Preserva imagem original com verificação SHA-256.',
  },
];

export interface ImportExecutionResult {
  completed: boolean;
  duplicate: boolean;
  source: SourceRecord;
  storageMessage?: string;
}

export interface ImportServiceDeps {
  storage?: IStorageService;
  findSourceBySha256?: typeof findSourceBySha256;
  createSource?: typeof createSource;
  updateSourcePipeline?: typeof updateSourcePipeline;
  createDocument?: typeof createDocument;
  recordAuditLog?: typeof recordAuditLog;
}

export async function processSourceImport(
  params: {
    ownerUserId: string | null;
    actorEmail: string;
    sourceKind: SourceKind;
    title: string;
    description?: string | null;
    categoryId?: string | null;
    projectId?: string | null;
    file?: Express.Multer.File;
  },
  deps: ImportServiceDeps = {}
): Promise<ImportExecutionResult> {
  const storage = deps.storage ?? getStorageService();
  const findBySha = deps.findSourceBySha256 ?? findSourceBySha256;
  const insertSource = deps.createSource ?? createSource;
  const patchSource = deps.updateSourcePipeline ?? updateSourcePipeline;
  const insertDocument = deps.createDocument ?? createDocument;
  const writeAudit = deps.recordAuditLog ?? recordAuditLog;

  if (!params.file) {
    // Cadastro prévio apenas de metadados (sem arquivo binário)
    const nowIso = new Date().toISOString();
    const source = await insertSource(params.ownerUserId, {
      category_id: params.categoryId ?? null,
      project_id: params.projectId ?? null,
      source_kind: params.sourceKind,
      title: params.title,
      description: params.description ?? null,
      storage_provider: 'unconfigured',
      storage_object_key: null,
      import_status: 'registered',
      pipeline_stage: 'db_registered',
      db_registered_at: nowIso,
      origin_type: 'extracted_from_document',
      validation_status: 'pending',
      metadata: {
        importer: params.sourceKind,
        metadataOnly: true,
      },
    });

    await writeAudit({
      actorUserId: params.ownerUserId,
      actorEmail: params.actorEmail,
      action: 'import.metadata_registered',
      resourceType: 'source',
      resourceId: source.id,
      summary: `Fonte pré-cadastrada sem arquivo físico: "${source.title}" (${params.sourceKind}).`,
    });

    return {
      completed: true,
      duplicate: false,
      source,
      storageMessage: 'Fonte registrada apenas com metadados (nenhum arquivo enviado).',
    };
  }

  // Etapa 1: Arquivo recebido
  const fileReceivedAt = new Date().toISOString();

  // Etapa 2: Arquivo validado + SHA-256
  const sha256Hash = storage.computeSha256(params.file.buffer);
  const fileValidatedAt = new Date().toISOString();

  const existing = await findBySha(sha256Hash);
  if (existing && existing.storage_object_key && existing.import_status !== 'storage_failed') {
    await writeAudit({
      actorUserId: params.ownerUserId,
      actorEmail: params.actorEmail,
      action: 'import.duplicate_skipped',
      resourceType: 'source',
      resourceId: existing.id,
      summary: `Importação idempotente ignorou arquivo duplicado "${params.file.originalname}" (SHA-256 coincidente).`,
    });
    return {
      completed: true,
      duplicate: true,
      source: existing,
      storageMessage:
        'Arquivo idêntico já preservado no GCS anteriormente (verificado por SHA-256). Nenhum dado foi duplicado.',
    };
  }

  // Etapa 3: Registrado no PostgreSQL (ou reaproveitamento de tentativa anterior que falhou no GCS)
  const dbRegisteredAt = new Date().toISOString();
  let source = existing
    ? await patchSource(existing.id, {
        import_status: 'registered',
        pipeline_stage: 'db_registered',
        storage_object_key: null,
        storage_error: null,
      })
    : await insertSource(params.ownerUserId, {
        category_id: params.categoryId ?? null,
        project_id: params.projectId ?? null,
        source_kind: params.sourceKind,
        title: params.title,
        description: params.description ?? null,
        original_filename: params.file.originalname,
        mime_type: params.file.mimetype,
        file_size_bytes: params.file.size,
        sha256_hash: sha256Hash,
        storage_provider: 'unconfigured',
        storage_object_key: null,
        import_status: 'registered',
        pipeline_stage: 'db_registered',
        file_received_at: fileReceivedAt,
        file_validated_at: fileValidatedAt,
        db_registered_at: dbRegisteredAt,
        origin_type: 'extracted_from_document',
        validation_status: 'pending',
        metadata: {
          importer: params.sourceKind,
        },
      });

  // Etapa 4: Preservação obrigatória no Google Cloud Storage
  let stored;
  try {
    stored = await storage.storeOriginalFile({
      buffer: params.file.buffer,
      originalFilename: params.file.originalname,
      mimeType: params.file.mimetype,
      sourceKind: params.sourceKind,
    });
  } catch (err) {
    const failureReason =
      err instanceof Error ? err.message.slice(0, 220) : 'Falha ao enviar arquivo original para o GCS.';
    source = await patchSource(source.id, {
      storage_provider: 'unconfigured',
      storage_object_key: null,
      import_status: 'storage_failed',
      pipeline_stage: 'storage_failed',
      storage_error: failureReason,
    });

    await writeAudit({
      actorUserId: params.ownerUserId,
      actorEmail: params.actorEmail,
      action: 'import.storage_failed',
      resourceType: 'source',
      resourceId: source.id,
      summary: `Importação bloqueada: arquivo "${params.file.originalname}" não foi preservado no GCS (${failureReason}).`,
    });

    return {
      completed: false,
      duplicate: false,
      source,
      storageMessage: failureReason,
    };
  }

  if (!stored.stored || !stored.objectKey) {
    const failureReason =
      stored.message ??
      'Google Cloud Storage não configurado ou indisponível: importação não pode ser concluída sem preservar o arquivo original.';
    source = await patchSource(source.id, {
      storage_provider: 'unconfigured',
      storage_object_key: null,
      import_status: 'storage_failed',
      pipeline_stage: 'storage_failed',
      storage_error: failureReason,
    });

    await writeAudit({
      actorUserId: params.ownerUserId,
      actorEmail: params.actorEmail,
      action: 'import.storage_failed',
      resourceType: 'source',
      resourceId: source.id,
      summary: `Importação não concluída: arquivo "${params.file.originalname}" sem preservação no GCS.`,
    });

    return {
      completed: false,
      duplicate: false,
      source,
      storageMessage: failureReason,
    };
  }

  const gcsStoredAt = new Date().toISOString();
  source = await patchSource(source.id, {
    storage_provider: 'gcs',
    storage_object_key: stored.objectKey,
    import_status: 'stored',
    pipeline_stage: 'gcs_stored',
    gcs_stored_at: gcsStoredAt,
    storage_error: null,
  });

  // Etapa 5: Conteúdo extraído e indexado (quando aplicável)
  const canExtractText = params.sourceKind === 'txt' || params.sourceKind === 'markdown';
  const extractedText = canExtractText
    ? params.file.buffer.toString('utf8').slice(0, 150000)
    : null;

  await insertDocument(params.ownerUserId, {
    source_id: source.id,
    category_id: params.categoryId ?? null,
    project_id: params.projectId ?? null,
    title: params.title,
    description: params.description ?? null,
    document_type: params.sourceKind,
    original_filename: params.file.originalname,
    mime_type: params.file.mimetype,
    file_size_bytes: params.file.size,
    sha256_hash: sha256Hash,
    storage_object_key: stored.objectKey,
    original_content: extractedText,
    summary: null,
    origin_type: 'extracted_from_document',
    validation_status: 'pending',
    privacy_level: 'private',
    document_date: null,
  });

  if (canExtractText) {
    const contentIndexedAt = new Date().toISOString();
    source = await patchSource(source.id, {
      storage_object_key: stored.objectKey,
      import_status: 'processed',
      pipeline_stage: 'extracted_indexed',
      content_indexed_at: contentIndexedAt,
      storage_error: null,
    });
  }

  await writeAudit({
    actorUserId: params.ownerUserId,
    actorEmail: params.actorEmail,
    action: 'import.completed',
    resourceType: 'source',
    resourceId: source.id,
    summary: `Fonte "${source.title}" (${params.sourceKind}) preservada no GCS com integridade SHA-256.`,
  });

  return {
    completed: true,
    duplicate: false,
    source,
    storageMessage: canExtractText
      ? 'Arquivo preservado no GCS, conteúdo textual extraído e indexado no PostgreSQL.'
      : 'Arquivo original preservado no GCS e catalogado no PostgreSQL.',
  };
}
