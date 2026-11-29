import express, { Router, type NextFunction, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { requireAdmin, type AuthenticatedRequest } from '../authorization/requireAdmin.ts';
import {
  BackupImportError,
  BackupImportService,
  getBackupImportService,
} from '../services/backupImportService.ts';

const CreateSessionSchema = z.object({
  originalFilename: z.string().trim().min(1).max(240),
  mimeType: z.string().trim().min(1).max(160).default('application/zip'),
  expectedSizeBytes: z.number().int().positive(),
  zipSha256: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'SHA-256 inválido.'),
  originSelection: z.enum(['auto', 'chatgpt', 'grok', 'google_takeout', 'claude']).default('auto'),
});

const ExtractSessionSchema = z
  .object({
    overrideOrigin: z.enum(['chatgpt', 'grok', 'google_takeout', 'claude']).optional(),
    preserveAttachmentsInGcs: z.boolean().optional().default(true),
    includeInlinePayload: z.boolean().optional(),
  })
  .optional();

function parseContentRangeHeader(
  header: string | undefined,
  chunkLength: number,
  fallbackStart?: string,
  fallbackTotal?: string
): { startByte: number; endByteInclusive: number; totalBytes: number } | null {
  if (header) {
    const match = header.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    if (match) {
      return {
        startByte: Number.parseInt(match[1], 10),
        endByteInclusive: Number.parseInt(match[2], 10),
        totalBytes: Number.parseInt(match[3], 10),
      };
    }
  }

  if (fallbackStart && fallbackTotal) {
    const startByte = Number.parseInt(fallbackStart, 10);
    const totalBytes = Number.parseInt(fallbackTotal, 10);
    if (Number.isFinite(startByte) && Number.isFinite(totalBytes) && chunkLength > 0) {
      return {
        startByte,
        endByteInclusive: startByte + chunkLength - 1,
        totalBytes,
      };
    }
  }

  return null;
}

function extractBearerToken(req: AuthenticatedRequest): string {
  const raw = req.headers.authorization;
  if (typeof raw === 'string' && /^Bearer\s+/i.test(raw)) {
    return raw.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function enforceStrictVerifiedOwner(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.isDevBypass || !req.verifiedByIdToken || !req.authUser?.firebaseUid) {
    res.status(403).json({
      error: 'AUTH_TOKEN_REQUIRED',
      message:
        'A importação e o acesso a backups privados exigem autenticação real via Google ID Token.',
    });
    return;
  }
  next();
}

function handleRouteError(err: unknown, res: Response): void {
  if (err instanceof BackupImportError) {
    res.status(err.statusCode).json({
      error: err.code,
      message: err.message,
      ...(err.details ?? {}),
    });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Erro interno no importador de backups.';
  if (msg === 'OBJECT_NOT_FOUND') {
    res.status(404).json({
      error: 'OBJECT_NOT_FOUND',
      message: 'Arquivo não encontrado no armazenamento privado.',
    });
    return;
  }
  res.status(500).json({
    error: 'BACKUP_IMPORT_INTERNAL_ERROR',
    message: msg,
  });
}

export interface BackupImportRouterDeps {
  service?: BackupImportService;
  authMiddleware?: RequestHandler;
}

export function createBackupImportRoutes(deps: BackupImportRouterDeps = {}): Router {
  const router = Router();
  const getService = () => deps.service ?? getBackupImportService();
  const authMw = deps.authMiddleware ?? (requireAdmin as unknown as RequestHandler);

  router.use(authMw);
  router.use(enforceStrictVerifiedOwner);

  router.get('/storage-status', async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const status = await getService().getStorageReadiness();
      res.json(status);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/sessions', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = CreateSessionSchema.parse(req.body);
      const session = await getService().createUploadSession({
        ownerUid: req.authUser!.firebaseUid,
        originalFilename: parsed.originalFilename,
        mimeType: parsed.mimeType,
        expectedSizeBytes: parsed.expectedSizeBytes,
        zipSha256: parsed.zipSha256,
        originSelection: parsed.originSelection,
        callerIdToken: extractBearerToken(req),
      });

      res.status(201).json({
        sessionId: session.id,
        objectKey: session.objectKey,
        expectedSizeBytes: session.expectedSizeBytes,
        zipSha256: session.zipSha256,
        committedBytes: session.committedBytes,
        completed: session.completed,
        verified: session.verified,
        uploadSessionExpired: session.uploadSessionExpired,
        chunkSizeRecommendedBytes: 4 * 1024 * 1024, // 4 MiB (múltiplo de 256 KiB exigido pelo GCS)
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/sessions/:sessionId', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const session = await getService().refreshSessionProgress(
        req.params.sessionId,
        req.authUser!.firebaseUid,
        extractBearerToken(req)
      );
      res.json({
        sessionId: session.id,
        objectKey: session.objectKey,
        originalFilename: session.originalFilename,
        expectedSizeBytes: session.expectedSizeBytes,
        zipSha256: session.zipSha256,
        committedBytes: session.committedBytes,
        completed: session.completed,
        verified: session.verified,
        uploadSessionExpired: session.uploadSessionExpired,
        verifiedObject: session.verifiedObject,
        hasExtractedCache: Boolean(session.extractedSummary),
        chunkSizeRecommendedBytes: 4 * 1024 * 1024,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/sessions/:sessionId/recover-upload', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const session = await getService().rotateUploadSession(
        req.params.sessionId,
        req.authUser!.firebaseUid,
        extractBearerToken(req)
      );
      res.json({
        sessionId: session.id,
        objectKey: session.objectKey,
        expectedSizeBytes: session.expectedSizeBytes,
        zipSha256: session.zipSha256,
        committedBytes: session.committedBytes,
        completed: session.completed,
        verified: session.verified,
        uploadSessionExpired: session.uploadSessionExpired,
        chunkSizeRecommendedBytes: 4 * 1024 * 1024,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.put(
    '/sessions/:sessionId/chunk',
    express.raw({ type: ['application/octet-stream', 'application/zip'], limit: '16mb' }),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body;
        if (!Buffer.isBuffer(body) || body.byteLength === 0) {
          res.status(400).json({
            error: 'EMPTY_CHUNK',
            message: 'Corpo binário do chunk ausente ou vazio.',
          });
          return;
        }

        const range = parseContentRangeHeader(
          typeof req.headers['content-range'] === 'string'
            ? req.headers['content-range']
            : undefined,
          body.byteLength,
          typeof req.headers['x-chunk-start'] === 'string'
            ? req.headers['x-chunk-start']
            : undefined,
          typeof req.headers['x-total-bytes'] === 'string'
            ? req.headers['x-total-bytes']
            : undefined
        );

        if (!range) {
          res.status(400).json({
            error: 'CONTENT_RANGE_REQUIRED',
            message: 'Cabeçalho Content-Range (ou x-chunk-start / x-total-bytes) obrigatório.',
          });
          return;
        }

        const result = await getService().uploadChunk({
          sessionId: req.params.sessionId,
          ownerUid: req.authUser!.firebaseUid,
          startByte: range.startByte,
          endByteInclusive: range.endByteInclusive,
          totalBytes: range.totalBytes,
          chunk: new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
          callerIdToken: extractBearerToken(req),
        });

        res.json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/sessions/:sessionId/complete', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const session = await getService().completeAndVerifyUpload(
        req.params.sessionId,
        req.authUser!.firebaseUid,
        extractBearerToken(req)
      );
      res.json({
        sessionId: session.id,
        verified: session.verified,
        objectKey: session.objectKey,
        verifiedObject: session.verifiedObject,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/sessions/:sessionId/extract', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = ExtractSessionSchema.parse(req.body);
      const extracted = await getService().extractVerifiedBackup({
        sessionId: req.params.sessionId,
        ownerUid: req.authUser!.firebaseUid,
        overrideOrigin: parsed?.overrideOrigin,
        preserveAttachmentsInGcs: parsed?.preserveAttachmentsInGcs ?? true,
        callerIdToken: extractBearerToken(req),
      });

      const r = extracted.result;
      const counts = {
        conversations: r.conversations.length,
        messages: r.conversations.reduce((sum, c) => sum + c.messages.length, 0),
        notebooks: r.notebooks.length,
        notebookSources: r.notebooks.reduce((sum, n) => sum + n.sources.length, 0),
        notebookArtifacts: r.notebooks.reduce((sum, n) => sum + n.artifacts.length, 0),
        documents: r.documents.length,
        attachments: r.attachments.length,
      };

      // Só embute payload inline se explícito ou relativamente leve; backups gigantes usam /items paginado
      const approxSerializedBytes =
        Buffer.byteLength(JSON.stringify(r.notebooks), 'utf8') +
        Buffer.byteLength(JSON.stringify(r.documents), 'utf8') +
        Buffer.byteLength(JSON.stringify(r.attachments), 'utf8') +
        r.conversations.reduce((s, c) => s + Buffer.byteLength(JSON.stringify(c), 'utf8'), 0);

      const inlineAllowed =
        parsed?.includeInlinePayload === true ||
        (parsed?.includeInlinePayload !== false && approxSerializedBytes <= 10 * 1024 * 1024);

      res.json({
        sessionId: extracted.session.id,
        adapterVersion: extracted.adapterVersion,
        detectedOrigin: extracted.detectedOrigin,
        preAnalysis: extracted.preAnalysis,
        filePreserved: {
          preserved: Boolean(extracted.session.verified && extracted.session.verifiedObject?.persisted),
          provider: 'gcs',
          storageObjectKey: extracted.session.objectKey,
          verifiedAt: extracted.session.verifiedObject?.verifiedAt ?? null,
          sizeBytes: extracted.session.verifiedObject?.sizeBytes ?? extracted.session.expectedSizeBytes,
        },
        counts,
        securityIgnoredFiles: r.securityIgnoredFiles,
        unrecognizedFiles: r.unrecognizedFiles,
        skippedFiles: r.skippedFiles,
        warnings: r.warnings,
        errors: r.errors,
        inlineIncluded: inlineAllowed,
        payload: inlineAllowed
          ? {
              conversations: r.conversations,
              notebooks: r.notebooks,
              documents: r.documents,
              attachments: r.attachments,
            }
          : null,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/sessions/:sessionId/items', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const kindRaw = String(req.query.kind ?? 'conversations');
      if (
        kindRaw !== 'conversations' &&
        kindRaw !== 'notebooks' &&
        kindRaw !== 'documents' &&
        kindRaw !== 'attachments'
      ) {
        res.status(400).json({
          error: 'INVALID_KIND',
          message: 'Parâmetro "kind" deve ser conversations, notebooks, documents ou attachments.',
        });
        return;
      }

      const offset = Number.parseInt(String(req.query.offset ?? '0'), 10) || 0;
      const limit = Number.parseInt(String(req.query.limit ?? '25'), 10) || 25;

      const slice = await getService().getExtractedItemsSlice({
        sessionId: req.params.sessionId,
        ownerUid: req.authUser!.firebaseUid,
        kind: kindRaw,
        offset,
        limit,
        callerIdToken: extractBearerToken(req),
      });
      res.json(slice);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get('/objects/download', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const objectKey = typeof req.query.key === 'string' ? req.query.key.trim() : '';
      const opened = await getService().openPrivateDownloadStream(objectKey);

      res.setHeader('Content-Type', opened.contentType || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${opened.filename.replace(/"/g, '')}"`
      );
      if (opened.sizeBytes > 0) {
        res.setHeader('Content-Length', String(opened.sizeBytes));
      }

      opened.stream.on('error', (streamErr) => {
        if (!res.headersSent) {
          handleRouteError(streamErr, res);
        } else {
          res.end();
        }
      });
      opened.stream.pipe(res);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  return router;
}

export const backupImportRoutes = createBackupImportRoutes();
