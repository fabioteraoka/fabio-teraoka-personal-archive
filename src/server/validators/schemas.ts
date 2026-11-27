import path from 'path';
import { z } from 'zod';

export const OriginTypeSchema = z.enum([
  'owner_confirmed',
  'extracted_from_document',
  'reported_in_conversation',
  'ai_generated',
  'pending_validation',
]);

export const ValidationStatusSchema = z.enum([
  'pending',
  'validated',
  'needs_review',
  'rejected',
]);

export const PrivacyLevelSchema = z.enum([
  'private',
  'restricted',
  'public_approved',
]);

export const ProjectStatusSchema = z.enum([
  'planning',
  'active',
  'paused',
  'completed',
  'archived',
]);

export const SourceKindSchema = z.enum([
  'chatgpt_zip',
  'google_takeout',
  'grok_export',
  'pdf',
  'docx',
  'xlsx',
  'txt',
  'markdown',
  'image',
  'manual_entry',
  'other',
]);

const optionalUuid = z
  .string()
  .uuid()
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null));

const optionalText = (max = 10000) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null));

export const CategoryInputSchema = z.object({
  parent_id: optionalUuid,
  code: optionalText(20),
  name: z.string().trim().min(2, 'O nome da categoria deve ter pelo menos 2 caracteres.').max(120),
  description: optionalText(1000),
  sort_order: z.coerce.number().int().min(0).max(9999).default(0),
  is_archived: z.boolean().optional().default(false),
  privacy_level: PrivacyLevelSchema.optional().default('private'),
});

export const ProjectInputSchema = z.object({
  category_id: optionalUuid,
  organization_id: optionalUuid,
  title: z.string().trim().min(2, 'O título do projeto é obrigatório.').max(200),
  description: optionalText(5000),
  status: ProjectStatusSchema.default('active'),
  origin_type: OriginTypeSchema.default('owner_confirmed'),
  validation_status: ValidationStatusSchema.default('validated'),
  privacy_level: PrivacyLevelSchema.default('private'),
  started_at: optionalText(20),
  target_date: optionalText(20),
});

export const DocumentInputSchema = z.object({
  source_id: optionalUuid,
  category_id: optionalUuid,
  project_id: optionalUuid,
  title: z.string().trim().min(2, 'O título do documento é obrigatório.').max(240),
  description: optionalText(5000),
  document_type: z.string().trim().min(1).max(80).default('general'),
  original_content: optionalText(200000),
  summary: optionalText(20000),
  origin_type: OriginTypeSchema.default('extracted_from_document'),
  validation_status: ValidationStatusSchema.default('pending'),
  privacy_level: PrivacyLevelSchema.default('private'),
  document_date: optionalText(20),
});

export const ConversationMessageInputSchema = z.object({
  sequence_order: z.coerce.number().int().min(1),
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  author_name: optionalText(120),
  content: z.string().trim().min(1, 'O conteúdo da mensagem não pode ficar vazio.').max(100000),
  message_timestamp: optionalText(40),
});

export const ConversationInputSchema = z.object({
  source_id: optionalUuid,
  category_id: optionalUuid,
  project_id: optionalUuid,
  category_ids: z.array(z.string().uuid()).optional(),
  project_ids: z.array(z.string().uuid()).optional(),
  external_conversation_id: optionalText(200),
  ai_provider: z.string().trim().min(1).max(60).default('chatgpt'),
  title: z.string().trim().min(2, 'O título da conversa é obrigatório.').max(240),
  description: optionalText(5000),
  summary: optionalText(20000),
  origin_type: OriginTypeSchema.default('reported_in_conversation'),
  validation_status: ValidationStatusSchema.default('pending'),
  privacy_level: PrivacyLevelSchema.default('private'),
  conversation_started_at: optionalText(40),
  messages: z.array(ConversationMessageInputSchema).min(1, 'Inclua ao menos uma mensagem na conversa.'),
});

export const KnowledgeNoteInputSchema = z.object({
  category_id: optionalUuid,
  project_id: optionalUuid,
  source_id: optionalUuid,
  source_conversation_id: optionalUuid,
  source_document_id: optionalUuid,
  title: z.string().trim().min(2, 'O título do conhecimento é obrigatório.').max(240),
  description: optionalText(5000),
  original_content: optionalText(100000),
  summary: optionalText(20000),
  interpretation: optionalText(20000),
  confirmed_fact: optionalText(20000),
  origin_type: OriginTypeSchema.default('pending_validation'),
  validation_status: ValidationStatusSchema.default('pending'),
  privacy_level: PrivacyLevelSchema.default('private'),
});

export const DecisionInputSchema = z.object({
  category_id: optionalUuid,
  project_id: optionalUuid,
  source_id: optionalUuid,
  title: z.string().trim().min(2, 'O título da decisão é obrigatório.').max(240),
  description: optionalText(5000),
  context: optionalText(20000),
  decision_made: z.string().trim().min(2, 'Descreva a decisão tomada.').max(20000),
  rationale: optionalText(20000),
  decided_at: optionalText(40),
  origin_type: OriginTypeSchema.default('owner_confirmed'),
  validation_status: ValidationStatusSchema.default('validated'),
  privacy_level: PrivacyLevelSchema.default('private'),
});

export const ShareInputSchema = z.object({
  target_type: z.enum(['knowledge_note', 'decision', 'project', 'document_summary']),
  target_id: z.string().uuid('Selecione um registro válido para compartilhar.'),
  public_title: z.string().trim().min(2, 'O título público é obrigatório.').max(240),
  public_summary: z.string().trim().min(5, 'Informe um resumo seguro para exibição pública.').max(15000),
  expires_at: optionalText(40),
  is_listed_publicly: z.boolean().default(false),
});

export const ImportUploadSchema = z.object({
  source_kind: SourceKindSchema,
  title: z.string().trim().min(2, 'Informe um título para o lote/documento importado.').max(240),
  description: optionalText(3000),
  category_id: optionalUuid,
  project_id: optionalUuid,
});

const ALLOWED_EXTENSIONS = new Set([
  '.zip',
  '.json',
  '.pdf',
  '.docx',
  '.xlsx',
  '.csv',
  '.txt',
  '.md',
  '.markdown',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

const ALLOWED_MIME_PREFIXES = [
  'application/zip',
  'application/x-zip-compressed',
  'application/json',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/markdown',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/octet-stream',
];

export function validateUploadedFile(file: Express.Multer.File): { valid: boolean; reason?: string } {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      reason: `Extensão de arquivo não permitida (${ext || 'sem extensão'}). Permitidos: ZIP, JSON, PDF, DOCX, XLSX, CSV, TXT, MD, PNG, JPG, WEBP.`,
    };
  }

  const mimeOk = ALLOWED_MIME_PREFIXES.some((allowed) => file.mimetype.toLowerCase().startsWith(allowed));
  if (!mimeOk) {
    return {
      valid: false,
      reason: `Tipo MIME não autorizado (${file.mimetype}).`,
    };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      reason: 'O arquivo enviado está vazio.',
    };
  }

  return { valid: true };
}
