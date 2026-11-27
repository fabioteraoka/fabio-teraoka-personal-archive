import type { SourceKind, SourceRecord } from '../../types/archive.ts';
import { recordAuditLog } from '../repositories/auditRepository.ts';
import {
  createDocument,
  createSource,
  findSourceBySha256,
} from '../repositories/sourceDocumentRepository.ts';
import { getStorageService } from '../storage/StorageService.ts';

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
    readyForAutoParse: false,
    notes: 'Registra e valida integridade do pacote original; parser automático previsto para a fase 2.',
  },
  {
    kind: 'google_takeout',
    label: 'Google Takeout',
    acceptedExtensions: ['.zip'],
    readyForAutoParse: false,
    notes: 'Preserva o arquivo compacto original com hash SHA-256 para processamento modular futuro.',
  },
  {
    kind: 'grok_export',
    label: 'Exportação do Grok',
    acceptedExtensions: ['.json', '.zip'],
    readyForAutoParse: false,
    notes: 'Registra fonte e integridade do arquivo exportado sem exclusão do original.',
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
    notes: 'Texto simples validado com preservação de conteúdo e hash SHA-256.',
  },
  {
    kind: 'markdown',
    label: 'Markdown',
    acceptedExtensions: ['.md', '.markdown'],
    readyForAutoParse: true,
    notes: 'Documento Markdown preservado com leitura segura do texto original.',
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
  duplicate: boolean;
  source: SourceRecord;
  storageMessage?: string;
}

export async function processSourceImport(params: {
  ownerUserId: string;
  actorEmail: string;
  sourceKind: SourceKind;
  title: string;
  description?: string | null;
  categoryId?: string | null;
  projectId?: string | null;
  file?: Express.Multer.File;
}): Promise<ImportExecutionResult> {
  const storage = getStorageService();

  let sha256Hash: string | null = null;
  let storageProvider: 'gcs' | 'unconfigured' = 'unconfigured';
  let storageObjectKey: string | null = null;
  let storageMessage: string | undefined;
  let extractedText: string | null = null;

  if (params.file) {
    sha256Hash = storage.computeSha256(params.file.buffer);

    const existing = await findSourceBySha256(sha256Hash);
    if (existing) {
      await recordAuditLog({
        actorUserId: params.ownerUserId,
        actorEmail: params.actorEmail,
        action: 'import.duplicate_skipped',
        resourceType: 'source',
        resourceId: existing.id,
        summary: `Importação idempotente ignorou arquivo duplicado "${params.file.originalname}" (SHA-256 coincidente).`,
      });
      return {
        duplicate: true,
        source: existing,
        storageMessage: 'Arquivo idêntico já registrado anteriormente (verificado por SHA-256). Nenhum dado foi duplicado.',
      };
    }

    const stored = await storage.storeOriginalFile({
      buffer: params.file.buffer,
      originalFilename: params.file.originalname,
      mimeType: params.file.mimetype,
      sourceKind: params.sourceKind,
    });

    storageProvider = stored.provider;
    storageObjectKey = stored.objectKey;
    storageMessage = stored.message;

    if (params.sourceKind === 'txt' || params.sourceKind === 'markdown') {
      const text = params.file.buffer.toString('utf8');
      extractedText = text.slice(0, 150000);
    }
  }

  const importStatus = storageObjectKey ? 'stored' : 'registered';

  const source = await createSource(params.ownerUserId, {
    category_id: params.categoryId ?? null,
    project_id: params.projectId ?? null,
    source_kind: params.sourceKind,
    title: params.title,
    description: params.description ?? null,
    original_filename: params.file?.originalname ?? null,
    mime_type: params.file?.mimetype ?? null,
    file_size_bytes: params.file?.size ?? null,
    sha256_hash: sha256Hash,
    storage_provider: storageProvider,
    storage_object_key: storageObjectKey,
    import_status: importStatus,
    origin_type: 'extracted_from_document',
    validation_status: 'pending',
    metadata: {
      importer: params.sourceKind,
      storageNote: storageMessage ?? null,
    },
  });

  if (params.file) {
    await createDocument(params.ownerUserId, {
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
      storage_object_key: storageObjectKey,
      original_content: extractedText,
      summary: null,
      origin_type: 'extracted_from_document',
      validation_status: 'pending',
      privacy_level: 'private',
      document_date: null,
    });
  }

  await recordAuditLog({
    actorUserId: params.ownerUserId,
    actorEmail: params.actorEmail,
    action: 'import.registered',
    resourceType: 'source',
    resourceId: source.id,
    summary: `Fonte "${source.title}" (${params.sourceKind}) registrada com integridade SHA-256.`,
  });

  return {
    duplicate: false,
    source,
    storageMessage,
  };
}
