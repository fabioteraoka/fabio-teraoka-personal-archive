import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  isDatabaseUuid,
  requireAdmin,
  requireSyncedDatabaseUser,
  type AuthenticatedRequest,
} from '../authorization/requireAdmin.ts';
import { getServerConfig } from '../config/env.ts';
import { getMigrationStatus, runMigrations } from '../database/migrator.ts';
import { isDatabaseConfigured } from '../database/pool.ts';
import { listAuditLogs, recordAuditLog } from '../repositories/auditRepository.ts';
import {
  createCategory,
  listCategories,
  setCategoryArchived,
  updateCategory,
} from '../repositories/categoryRepository.ts';
import {
  createConversation,
  getConversationWithMessages,
  listConversations,
  updateConversationStatus,
} from '../repositories/conversationRepository.ts';
import {
  getDashboardSummary,
  getTimelineEntries,
  searchArchive,
} from '../repositories/dashboardSearchRepository.ts';
import {
  createDecision,
  createKnowledgeNote,
  listDecisions,
  listKnowledgeNotes,
  updateKnowledgeNote,
} from '../repositories/knowledgeDecisionRepository.ts';
import { createProject, listProjects, updateProject } from '../repositories/projectRepository.ts';
import { createShare, listShares, revokeShare } from '../repositories/shareRepository.ts';
import {
  createDocument,
  listDocuments,
  listSources,
  updateDocument,
} from '../repositories/sourceDocumentRepository.ts';
import {
  createIntegrationCredential,
  CreateAiKeyInputSchema,
  listAiIngestionQueueRecords,
  listAiIntegrationKeys,
  reviewAiIngestionItem,
  revokeIntegrationCredential,
} from '../services/aiIngestionService.ts';
import {
  BackupRestoreTestInputSchema,
  BackupRunInputSchema,
  getBackupOverview,
  recordBackupExecution,
  recordBackupRestoreDrill,
  resolveBackupAlertRecord,
} from '../services/backupService.ts';
import { runIntegrationDiagnostics } from '../services/diagnosticsService.ts';
import { firestoreAiBridge } from '../services/firestoreAiBridgeService.ts';
import { IMPORTER_REGISTRY, processSourceImport } from '../services/importService.ts';
import {
  CategoryInputSchema,
  ConversationInputSchema,
  DecisionInputSchema,
  DocumentInputSchema,
  ImportUploadSchema,
  KnowledgeNoteInputSchema,
  ProjectInputSchema,
  ShareInputSchema,
  ValidationStatusSchema,
  validateUploadedFile,
} from '../validators/schemas.ts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireDatabaseConnectionOnly(_req: Request, res: Response, next: NextFunction): void {
  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'DATABASE_NOT_CONFIGURED',
      message:
        'O banco PostgreSQL (Neon) ainda não está configurado. Defina DATABASE_URL nas variáveis de ambiente do servidor.',
    });
    return;
  }
  next();
}

const requireDatabase = requireSyncedDatabaseUser;

function getUploadMiddleware() {
  const { maxUploadSizeMb } = getServerConfig();
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxUploadSizeMb * 1024 * 1024,
      files: 1,
    },
  });
}

function isDbId(id: string | null | undefined): string | null {
  return isDatabaseUuid(id);
}

export const privateRoutes = Router();

const EMPTY_LIST_PATHS_IN_BYPASS = new Set([
  '/categories',
  '/projects',
  '/sources',
  '/documents',
  '/conversations',
  '/knowledge',
  '/decisions',
  '/timeline',
  '/search',
  '/shares',
  '/admin/audit-logs',
  '/admin/ai-keys',
  '/admin/ai-ingestion',
]);

// Proteção estrita: no modo DEV_AUTH_BYPASS não expor registros reais do banco nem permitir gravações
function devBypassDataGuard(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.isDevBypass) {
    next();
    return;
  }

  if (req.method === 'GET') {
    if (req.path === '/me') {
      res.json({ user: null, devAuthBypass: true });
      return;
    }
    if (req.path === '/imports/registry') {
      next();
      return;
    }
    if (req.path === '/dashboard') {
      res.json({
        counts: {
          conversations: 0,
          documents: 0,
          projects: 0,
          categories: 0,
          knowledgeNotes: 0,
          decisions: 0,
          pendingValidation: 0,
        },
        recentRecords: [],
        activeProjects: [],
        pendingItems: [],
        recentActivity: [],
        devBypassProtected: true,
      });
      return;
    }
    if (req.path === '/admin/migrations') {
      res.json({ applied: [], pending: [], devBypassProtected: true });
      return;
    }
    if (req.path === '/admin/diagnostics') {
      next();
      return;
    }
    if (req.path === '/admin/backups') {
      const cfg = getServerConfig();
      res.json({
        policy: {
          enabled: cfg.backupEnabled,
          destinationConfigured: cfg.backupDestinationConfigured,
          retentionDays: cfg.backupRetentionDays,
          versioningEnabled: cfg.backupVersioningEnabled,
          maxAgeHours: cfg.backupMaxAgeHours,
          runnerTokenConfigured: cfg.backupRunnerTokenConfigured,
          externalRunnerConfigured: false,
          schedulerConfigured: false,
        },
        lastCompletedBackup: null,
        lastRestoreTest: null,
        runs: [],
        restoreTests: [],
        alerts: [],
        devBypassProtected: true,
      });
      return;
    }
    if (EMPTY_LIST_PATHS_IN_BYPASS.has(req.path)) {
      res.json({ items: [], devBypassProtected: true });
      return;
    }
  }

  if (req.method === 'POST' && req.path === '/admin/diagnostics/test') {
    next();
    return;
  }

  res.status(403).json({
    error: 'DEV_BYPASS_PROTECTED',
    message:
      'Operação bloqueada no modo de bypass de desenvolvimento: dados reais e alterações exigem autenticação Firebase.',
  });
}

// Todas as rotas privadas exigem token Firebase Google verificado e autorização de administrador
privateRoutes.use(requireAdmin);
privateRoutes.use(devBypassDataGuard);

privateRoutes.get('/me', (req: AuthenticatedRequest, res) => {
  res.json({ user: req.authUser ?? null });
});

// Dashboard
privateRoutes.get('/dashboard', requireDatabase, async (_req, res) => {
  try {
    const summary = await getDashboardSummary();
    res.json(summary);
  } catch (err) {
    console.error('[Dashboard] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao carregar visão geral do arquivo.' });
  }
});

// Categorias
privateRoutes.get('/categories', requireDatabase, async (_req, res) => {
  try {
    const categories = await listCategories(true);
    res.json({ items: categories });
  } catch (err) {
    console.error('[Categories] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar categorias.' });
  }
});

privateRoutes.post('/categories', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = CategoryInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createCategory(parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'category.create',
      resourceType: 'category',
      resourceId: item.id,
      summary: `Categoria "${item.name}" criada.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Categories] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao criar categoria.' });
  }
});

privateRoutes.put('/categories/:id', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const parsed = CategoryInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await updateCategory(req.params.id, parsed.data);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Categoria não encontrada.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'category.update',
      resourceType: 'category',
      resourceId: item.id,
      summary: `Categoria "${item.name}" atualizada.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Categories] Erro ao atualizar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao atualizar categoria.' });
  }
});

privateRoutes.patch('/categories/:id/archive', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const isArchived = Boolean(req.body?.is_archived);
  try {
    const item = await setCategoryArchived(req.params.id, isArchived);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Categoria não encontrada.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: isArchived ? 'category.archive' : 'category.restore',
      resourceType: 'category',
      resourceId: item.id,
      summary: `Categoria "${item.name}" ${isArchived ? 'arquivada' : 'restaurada'}.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Categories] Erro ao arquivar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao alterar status da categoria.' });
  }
});

// Projetos
privateRoutes.get('/projects', requireDatabase, async (_req, res) => {
  try {
    const items = await listProjects();
    res.json({ items });
  } catch (err) {
    console.error('[Projects] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar projetos.' });
  }
});

privateRoutes.post('/projects', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = ProjectInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createProject(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'project.create',
      resourceType: 'project',
      resourceId: item.id,
      summary: `Projeto "${item.title}" cadastrado.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Projects] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao criar projeto.' });
  }
});

privateRoutes.put('/projects/:id', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const parsed = ProjectInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await updateProject(req.params.id, parsed.data);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Projeto não encontrado.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'project.update',
      resourceType: 'project',
      resourceId: item.id,
      summary: `Projeto "${item.title}" atualizado.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Projects] Erro ao atualizar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao atualizar projeto.' });
  }
});

// Fontes e Importação
privateRoutes.get('/imports/registry', (_req, res) => {
  res.json({ importers: IMPORTER_REGISTRY });
});

privateRoutes.get('/sources', requireDatabase, async (_req, res) => {
  try {
    const items = await listSources();
    res.json({ items });
  } catch (err) {
    console.error('[Sources] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar fontes registradas.' });
  }
});

privateRoutes.post('/imports/upload', requireDatabase, (req: AuthenticatedRequest, res) => {
  const upload = getUploadMiddleware().single('file');
  upload(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({
        error: 'UPLOAD_ERROR',
        message:
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? `O arquivo excede o limite máximo permitido (${getServerConfig().maxUploadSizeMb} MB).`
            : 'Erro ao processar envio do arquivo.',
      });
      return;
    }

    const parsed = ImportUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Dados de importação inválidos.',
      });
      return;
    }

    if (req.file) {
      const check = validateUploadedFile(req.file);
      if (!check.valid) {
        res.status(400).json({ error: 'INVALID_FILE', message: check.reason });
        return;
      }
    }

    const ownerDbId = isDbId(req.authUser?.id);
    if (!ownerDbId) {
      res.status(503).json({
        error: 'USER_SYNC_FAILED',
        message:
          req.userSyncError ??
          'Não foi possível sincronizar o usuário autenticado no PostgreSQL antes da importação.',
      });
      return;
    }

    try {
      const result = await processSourceImport({
        ownerUserId: ownerDbId,
        actorEmail: req.authUser!.email,
        sourceKind: parsed.data.source_kind,
        title: parsed.data.title,
        description: parsed.data.description,
        categoryId: parsed.data.category_id,
        projectId: parsed.data.project_id,
        file: req.file,
      });

      if (!result.completed) {
        res.status(422).json({
          error: 'ORIGINAL_FILE_NOT_PRESERVED',
          message:
            result.storageMessage ??
            'Importação bloqueada: o arquivo original não pôde ser preservado no Google Cloud Storage.',
          completed: false,
          duplicate: false,
          source: result.source,
        });
        return;
      }

      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      console.error('[Import] Erro:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'IMPORT_FAILED', message: 'Erro ao registrar importação no banco de dados.' });
    }
  });
});

// Documentos
privateRoutes.get('/documents', requireDatabase, async (_req, res) => {
  try {
    const items = await listDocuments();
    res.json({ items });
  } catch (err) {
    console.error('[Documents] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar documentos.' });
  }
});

privateRoutes.post('/documents', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = DocumentInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createDocument(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'document.create',
      resourceType: 'document',
      resourceId: item.id,
      summary: `Documento "${item.title}" cadastrado.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Documents] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao cadastrar documento.' });
  }
});

privateRoutes.put('/documents/:id', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const parsed = DocumentInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await updateDocument(req.params.id, parsed.data);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Documento não encontrado.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'document.update',
      resourceType: 'document',
      resourceId: item.id,
      summary: `Documento "${item.title}" atualizado.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Documents] Erro ao atualizar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao atualizar documento.' });
  }
});

// Conversas de IA
privateRoutes.get('/conversations', requireDatabase, async (_req, res) => {
  try {
    const items = await listConversations();
    res.json({ items });
  } catch (err) {
    console.error('[Conversations] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar conversas.' });
  }
});

privateRoutes.get('/conversations/:id', requireDatabase, async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  try {
    const item = await getConversationWithMessages(req.params.id);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Conversa não encontrada.' });
      return;
    }
    res.json({ item });
  } catch (err) {
    console.error('[Conversations] Erro ao buscar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao carregar mensagens da conversa.' });
  }
});

privateRoutes.post('/conversations', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = ConversationInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createConversation(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'conversation.create',
      resourceType: 'conversation',
      resourceId: item.id,
      summary: `Conversa "${item.title}" (${item.ai_provider}) registrada.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Conversations] Erro ao registrar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao registrar conversa.' });
  }
});

privateRoutes.patch('/conversations/:id', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const statusCheck = ValidationStatusSchema.safeParse(req.body?.validation_status);
  if (!statusCheck.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Situação de validação inválida.' });
    return;
  }

  try {
    const item = await updateConversationStatus(req.params.id, {
      validation_status: statusCheck.data,
      summary: typeof req.body?.summary === 'string' ? req.body.summary : null,
      category_id: UUID_REGEX.test(req.body?.category_id) ? req.body.category_id : null,
      project_id: UUID_REGEX.test(req.body?.project_id) ? req.body.project_id : null,
    });
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Conversa não encontrada.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'conversation.validate',
      resourceType: 'conversation',
      resourceId: item.id,
      summary: `Conversa "${item.title}" atualizada para "${statusCheck.data}".`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Conversations] Erro ao atualizar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao atualizar conversa.' });
  }
});

// Conhecimentos
privateRoutes.get('/knowledge', requireDatabase, async (_req, res) => {
  try {
    const items = await listKnowledgeNotes();
    res.json({ items });
  } catch (err) {
    console.error('[Knowledge] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar notas de conhecimento.' });
  }
});

privateRoutes.post('/knowledge', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = KnowledgeNoteInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createKnowledgeNote(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'knowledge.create',
      resourceType: 'knowledge_note',
      resourceId: item.id,
      summary: `Registro de conhecimento "${item.title}" criado.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Knowledge] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao salvar conhecimento.' });
  }
});

privateRoutes.put('/knowledge/:id', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }
  const parsed = KnowledgeNoteInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await updateKnowledgeNote(req.params.id, parsed.data);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Registro não encontrado.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'knowledge.update',
      resourceType: 'knowledge_note',
      resourceId: item.id,
      summary: `Conhecimento "${item.title}" atualizado.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Knowledge] Erro ao atualizar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao atualizar conhecimento.' });
  }
});

// Decisões
privateRoutes.get('/decisions', requireDatabase, async (_req, res) => {
  try {
    const items = await listDecisions();
    res.json({ items });
  } catch (err) {
    console.error('[Decisions] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar decisões.' });
  }
});

privateRoutes.post('/decisions', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = DecisionInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createDecision(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'decision.create',
      resourceType: 'decision',
      resourceId: item.id,
      summary: `Decisão "${item.title}" registrada.`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Decisions] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao registrar decisão.' });
  }
});

// Linha do tempo & Pesquisa
privateRoutes.get('/timeline', requireDatabase, async (_req, res) => {
  try {
    const items = await getTimelineEntries();
    res.json({ items });
  } catch (err) {
    console.error('[Timeline] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao carregar linha do tempo.' });
  }
});

privateRoutes.get('/search', requireDatabase, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const categoryId = typeof req.query.categoryId === 'string' && UUID_REGEX.test(req.query.categoryId) ? req.query.categoryId : undefined;
  const projectId = typeof req.query.projectId === 'string' && UUID_REGEX.test(req.query.projectId) ? req.query.projectId : undefined;
  const originType = typeof req.query.originType === 'string' && req.query.originType ? req.query.originType : undefined;
  const validationStatus = typeof req.query.validationStatus === 'string' && req.query.validationStatus ? req.query.validationStatus : undefined;
  const recordType = typeof req.query.recordType === 'string' && req.query.recordType ? req.query.recordType : undefined;
  const dateFrom = typeof req.query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateFrom) ? req.query.dateFrom : undefined;
  const dateTo = typeof req.query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateTo) ? req.query.dateTo : undefined;

  try {
    const items = await searchArchive({
      q,
      categoryId,
      projectId,
      originType,
      validationStatus,
      recordType,
      dateFrom,
      dateTo,
    });
    res.json({ items });
  } catch (err) {
    console.error('[Search] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao executar pesquisa no arquivo.' });
  }
});

// Compartilhamentos seletivos
privateRoutes.get('/shares', requireDatabase, async (_req, res) => {
  try {
    const items = await listShares();
    res.json({ items });
  } catch (err) {
    console.error('[Shares] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar compartilhamentos.' });
  }
});

privateRoutes.post('/shares', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = ShareInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const item = await createShare(isDbId(req.authUser?.id), parsed.data);
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'share.create',
      resourceType: 'share',
      resourceId: item.id,
      summary: `Compartilhamento seletivo "${item.public_title}" criado (somente leitura, sem arquivo original).`,
    });
    res.status(201).json({ item });
  } catch (err) {
    console.error('[Shares] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao criar compartilhamento.' });
  }
});

privateRoutes.post('/shares/:id/revoke', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }

  try {
    const item = await revokeShare(req.params.id);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Compartilhamento não encontrado.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'share.revoke',
      resourceType: 'share',
      resourceId: item.id,
      summary: `Compartilhamento "${item.public_title}" revogado.`,
    });
    res.json({ item });
  } catch (err) {
    console.error('[Shares] Erro ao revogar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao revogar compartilhamento.' });
  }
});

// Administração (Diagnóstico, Logs e Migrations)
const DiagnosticsTestSchema = z.object({
  target: z.enum(['postgresql', 'firebase_auth', 'gcs_storage', 'ai_api', 'backup']).optional(),
});

privateRoutes.get('/admin/diagnostics', async (req: AuthenticatedRequest, res) => {
  try {
    const report = await runIntegrationDiagnostics({
      liveTest: false,
      isDevBypass: Boolean(req.isDevBypass),
      verifiedByIdToken: Boolean(req.verifiedByIdToken),
    });
    res.json(report);
  } catch (err) {
    console.error('[Diagnostics] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DIAGNOSTICS_ERROR', message: 'Erro ao coletar diagnóstico das integrações.' });
  }
});

privateRoutes.post('/admin/diagnostics/test', async (req: AuthenticatedRequest, res) => {
  const parsed = DiagnosticsTestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Alvo de diagnóstico inválido.' });
    return;
  }

  try {
    const report = await runIntegrationDiagnostics({
      liveTest: true,
      target: parsed.data.target,
      isDevBypass: Boolean(req.isDevBypass),
      verifiedByIdToken: Boolean(req.verifiedByIdToken),
    });

    if (!req.isDevBypass && isDatabaseConfigured()) {
      try {
        await recordAuditLog({
          actorUserId: isDbId(req.authUser?.id),
          actorEmail: req.authUser?.email,
          action: 'admin.diagnostics_test',
          resourceType: 'system',
          summary: parsed.data.target
            ? `Teste real de integração executado para "${parsed.data.target}".`
            : 'Teste real completo de integrações externas executado.',
        });
      } catch {
        // Não interromper retorno do diagnóstico caso o schema ainda não tenha audit_logs
      }
    }

    res.json(report);
  } catch (err) {
    console.error('[Diagnostics] Erro no teste:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DIAGNOSTICS_ERROR', message: 'Falha ao executar teste das integrações.' });
  }
});

// Gestão de credenciais e fila de ingestão de outras IAs
privateRoutes.get('/admin/ai-keys', requireDatabase, async (_req, res) => {
  try {
    const items = await listAiIntegrationKeys();
    res.json({ items });
  } catch (err) {
    console.error('[AI Keys] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao listar credenciais de integração.' });
  }
});

privateRoutes.post('/admin/ai-keys', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = CreateAiKeyInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const result = await createIntegrationCredential({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email ?? null,
      name: parsed.data.name,
      source_app: parsed.data.source_app,
      scopes: parsed.data.scopes,
      expires_in_days: parsed.data.expires_in_days ?? null,
    });
    res.status(201).json(result);
  } catch (err) {
    console.error('[AI Keys] Erro ao criar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao gerar credencial de integração.' });
  }
});

privateRoutes.post('/admin/ai-keys/:id/revoke', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }

  try {
    const item = await revokeIntegrationCredential({
      id: req.params.id,
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email ?? null,
    });
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Credencial não encontrada.' });
      return;
    }
    res.json({ item });
  } catch (err) {
    console.error('[AI Keys] Erro ao revogar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao revogar credencial.' });
  }
});

privateRoutes.get('/admin/ai-ingestion', requireDatabase, async (req, res) => {
  const status =
    req.query.status === 'pending_review' ||
    req.query.status === 'approved' ||
    req.query.status === 'rejected'
      ? req.query.status
      : undefined;

  try {
    const items = await listAiIngestionQueueRecords(status);
    res.json({ items });
  } catch (err) {
    console.error('[AI Queue] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao consultar fila de ingestão.' });
  }
});

privateRoutes.post('/admin/ai-ingestion/:id/approve', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }

  try {
    const result = await reviewAiIngestionItem({
      id: req.params.id,
      decision: 'approve',
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email ?? null,
      reviewNotes: typeof req.body?.review_notes === 'string' ? req.body.review_notes : null,
      categoryId: UUID_REGEX.test(req.body?.category_id) ? req.body.category_id : null,
      projectId: UUID_REGEX.test(req.body?.project_id) ? req.body.project_id : null,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error, message: result.message });
      return;
    }
    res.json({ item: result.item });
  } catch (err) {
    console.error('[AI Queue] Erro ao aprovar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao aprovar item da fila.' });
  }
});

privateRoutes.post('/admin/ai-ingestion/:id/reject', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }

  try {
    const result = await reviewAiIngestionItem({
      id: req.params.id,
      decision: 'reject',
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email ?? null,
      reviewNotes: typeof req.body?.review_notes === 'string' ? req.body.review_notes : null,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ error: result.error, message: result.message });
      return;
    }
    res.json({ item: result.item });
  } catch (err) {
    console.error('[AI Queue] Erro ao rejeitar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao rejeitar item da fila.' });
  }
});

// Sincronização autenticada entre Cloud Firestore (cliente proprietário) e o bridge HTTPS da API de IAs
privateRoutes.post('/admin/ai-bridge/sync', (req: AuthenticatedRequest, res) => {
  if (req.isDevBypass || !req.verifiedByIdToken) {
    res.status(403).json({
      error: 'AUTH_REQUIRED',
      message: 'Sincronização da API de IAs exige sessão Google verificada.',
    });
    return;
  }

  try {
    const syncResult = firestoreAiBridge.syncFromFirestore(req.body ?? {});
    res.json(syncResult);
  } catch (err) {
    res.status(400).json({
      error: 'BRIDGE_SYNC_ERROR',
      message: err instanceof Error ? err.message : 'Dados inválidos na sincronização do bridge.',
    });
  }
});

privateRoutes.post('/admin/ai-bridge/ack', (req: AuthenticatedRequest, res) => {
  if (req.isDevBypass || !req.verifiedByIdToken) {
    res.status(403).json({
      error: 'AUTH_REQUIRED',
      message: 'Confirmação de sincronização exige sessão Google verificada.',
    });
    return;
  }

  try {
    const ackResult = firestoreAiBridge.acknowledgeSyncedItems(req.body ?? {});
    res.json(ackResult);
  } catch (err) {
    res.status(400).json({
      error: 'BRIDGE_ACK_ERROR',
      message: err instanceof Error ? err.message : 'Dados inválidos ao confirmar sincronização.',
    });
  }
});

// Estratégia real de Backup, restaurações e alertas
privateRoutes.get('/admin/backups', requireDatabase, async (_req, res) => {
  try {
    const overview = await getBackupOverview();
    res.json(overview);
  } catch (err) {
    console.error('[Backups] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao carregar histórico de backups.' });
  }
});

privateRoutes.post('/admin/backups/runs', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = BackupRunInputSchema.safeParse({
    ...req.body,
    trigger_type: req.body?.trigger_type ?? 'manual',
  });
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const result = await recordBackupExecution(parsed.data, {
      userId: isDbId(req.authUser?.id),
      email: req.authUser?.email ?? null,
    });
    if (!result.ok) {
      res.status(422).json(result);
      return;
    }
    res.status(201).json(result);
  } catch (err) {
    console.error('[Backups] Erro ao registrar execução:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao registrar execução de backup.' });
  }
});

privateRoutes.post('/admin/backups/restore-tests', requireDatabase, async (req: AuthenticatedRequest, res) => {
  const parsed = BackupRestoreTestInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    return;
  }

  try {
    const result = await recordBackupRestoreDrill(parsed.data, {
      userId: isDbId(req.authUser?.id),
      email: req.authUser?.email ?? null,
    });
    res.status(201).json(result);
  } catch (err) {
    console.error('[Backups] Erro ao registrar teste de restauração:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao registrar teste de restauração.' });
  }
});

privateRoutes.post('/admin/backups/alerts/:id/resolve', requireDatabase, async (req: AuthenticatedRequest, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'INVALID_ID', message: 'Identificador inválido.' });
    return;
  }

  try {
    const alert = await resolveBackupAlertRecord(req.params.id);
    if (!alert) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Alerta não encontrado.' });
      return;
    }
    await recordAuditLog({
      actorUserId: isDbId(req.authUser?.id),
      actorEmail: req.authUser?.email,
      action: 'backup.alert_resolved',
      resourceType: 'backup_alert',
      resourceId: alert.id,
      summary: `Alerta de backup "${alert.alert_type}" marcado como resolvido.`,
    });
    res.json({ alert });
  } catch (err) {
    console.error('[Backups] Erro ao resolver alerta:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao resolver alerta de backup.' });
  }
});

privateRoutes.get('/admin/audit-logs', requireDatabase, async (_req, res) => {
  try {
    const items = await listAuditLogs(100);
    res.json({ items });
  } catch (err) {
    console.error('[Audit] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao consultar logs de auditoria.' });
  }
});

privateRoutes.get('/admin/migrations', requireDatabaseConnectionOnly, async (_req, res) => {
  try {
    const status = await getMigrationStatus();
    res.json(status);
  } catch (err) {
    console.error('[Migrations] Erro:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'DB_ERROR', message: 'Erro ao verificar migrations.' });
  }
});

privateRoutes.post('/admin/migrations/run', requireDatabaseConnectionOnly, async (req: AuthenticatedRequest, res) => {
  try {
    const result = await runMigrations();
    try {
      await recordAuditLog({
        actorUserId: isDbId(req.authUser?.id),
        actorEmail: req.authUser?.email,
        action: 'admin.migrations_run',
        resourceType: 'system',
        summary: `Migrations executadas: ${result.executed.length} aplicadas (${result.alreadyApplied} anteriores).`,
      });
    } catch {
      // Caso audit_logs ainda não esteja disponível ou o usuário seja sincronizado na sequência
    }
    res.json(result);
  } catch (err) {
    console.error('[Migrations] Erro ao executar:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'MIGRATION_FAILED', message: 'Falha ao executar migrations no PostgreSQL.' });
  }
});
