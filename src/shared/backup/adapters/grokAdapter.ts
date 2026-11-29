import { makeDeterministicId } from '../firestoreChunking.ts';
import { readZipEntryText } from '../zipReader.ts';
import { detectSensitiveSecurityFile } from '../zipSecurity.ts';
import type {
  BackupPreAnalysis,
  NormalizedArchiveDocument,
  NormalizedAttachmentRef,
  NormalizedConversation,
  NormalizedMessage,
  ZipEntryMeta,
} from '../types.ts';
import {
  guessMimeTypeFromPath,
  parseTimestampFlexible,
  type BackupAdapterContext,
  type BackupExtractionResult,
  type BackupPlatformAdapter,
} from './types.ts';

interface GrokResponseRaw {
  _id?: string;
  id?: string;
  response_id?: string;
  conversation_id?: string;
  parent_response_id?: string | null;
  parent_id?: string | null;
  parent?: string | null;
  children?: string[];
  path?: string | string[] | null;
  sender?: string | null;
  role?: string | null;
  model?: string | null;
  model_id?: string | null;
  message?: string | null;
  content?: string | null;
  text?: string | null;
  create_time?: unknown;
  created_at?: unknown;
  update_time?: unknown;
  file_attachments?: Array<Record<string, unknown> | string>;
  attachments?: Array<Record<string, unknown> | string>;
  asset_ids?: string[];
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface GrokConversationItemRaw {
  conversation?: {
    id?: string;
    _id?: string;
    title?: string | null;
    summary?: string | null;
    create_time?: unknown;
    created_at?: unknown;
    update_time?: unknown;
    updated_at?: unknown;
    model?: string | null;
    [key: string]: unknown;
  };
  id?: string;
  title?: string | null;
  responses?: GrokResponseRaw[];
  messages?: GrokResponseRaw[];
  [key: string]: unknown;
}

function getBasename(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function normalizeGrokSender(sender: string | null | undefined): NormalizedMessage['role'] {
  const s = String(sender ?? '').trim().toLowerCase();
  if (!s || s === 'human' || s === 'user') return 'user';
  if (s === 'system') return 'system';
  if (s === 'tool' || s === 'function') return 'tool';
  return 'assistant';
}

function isGrokBackendEntry(entryPath: string): boolean {
  const base = getBasename(entryPath).toLowerCase();
  return base === 'prod-grok-backend.json' || /^grok-backend.*\.json$/.test(base);
}

function unwrapGrokResponse(raw: unknown): GrokResponseRaw {
  if (raw && typeof raw === 'object' && 'response' in raw) {
    const inner = (raw as { response?: unknown }).response;
    if (inner && typeof inner === 'object') {
      return inner as GrokResponseRaw;
    }
  }
  return (raw && typeof raw === 'object' ? raw : {}) as GrokResponseRaw;
}

function buildGrokAssetLookup(entries: ZipEntryMeta[]): Map<string, ZipEntryMeta> {
  const map = new Map<string, ZipEntryMeta>();
  for (const e of entries) {
    if (detectSensitiveSecurityFile(e.path).blocked) continue;
    const base = getBasename(e.path);
    map.set(e.path, e);
    map.set(base, e);
    const stem = base.replace(/\.[^.]+$/, '');
    if (stem) map.set(stem, e);
  }
  return map;
}

function extractGrokAttachmentsFromResponse(
  resp: GrokResponseRaw,
  assetLookup: Map<string, ZipEntryMeta>,
  attachmentByKey: Map<string, NormalizedAttachmentRef>
): NormalizedAttachmentRef[] {
  const refs: NormalizedAttachmentRef[] = [];
  const rawList: Array<Record<string, unknown> | string> = [
    ...(Array.isArray(resp.file_attachments) ? resp.file_attachments : []),
    ...(Array.isArray(resp.attachments) ? resp.attachments : []),
    ...(Array.isArray(resp.asset_ids) ? resp.asset_ids : []),
  ];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    let extId = '';
    let filename = '';
    let mimeType = '';
    let sizeBytes: number | null = null;
    let extraMeta: Record<string, unknown> | undefined;

    if (typeof item === 'string') {
      extId = item;
      filename = item;
    } else if (item && typeof item === 'object') {
      extId = String(
        item.asset_id ?? item.file_metadata_id ?? item.id ?? item._id ?? item.name ?? item.file_name ?? `ref_${i}`
      );
      filename = String(item.file_name ?? item.filename ?? item.name ?? item.asset_id ?? extId);
      mimeType = typeof item.mime_type === 'string' ? item.mime_type : typeof item.content_type === 'string' ? item.content_type : '';
      sizeBytes = typeof item.size === 'number' ? item.size : typeof item.file_size === 'number' ? item.file_size : null;
      extraMeta = item;
    }

    if (!extId) continue;
    const zipMatch = assetLookup.get(extId) ?? assetLookup.get(filename) ?? null;
    const dedupKey = zipMatch ? `zip:${zipMatch.path}` : `ext:${extId}`;

    let existing = attachmentByKey.get(dedupKey);
    if (!existing) {
      const resolvedFilename = zipMatch ? getBasename(zipMatch.path) : filename || extId;
      existing = {
        externalId: extId,
        zipEntryPath: zipMatch?.path ?? null,
        filename: resolvedFilename,
        mimeType: mimeType || guessMimeTypeFromPath(zipMatch?.path ?? resolvedFilename),
        sizeBytes: sizeBytes ?? zipMatch?.uncompressedSize ?? null,
        sha256Hash: null,
        storageObjectKey: null,
        sourcePlatform: 'grok',
        metadata: extraMeta,
      };
      attachmentByKey.set(dedupKey, existing);
    }
    refs.push(existing);
  }

  return refs;
}

export const grokAdapter: BackupPlatformAdapter = {
  id: 'grok',
  label: 'Grok (xAI)',
  readyForAutoParse: true,
  version: 'grok-zip-v2',

  async analyze(ctx: BackupAdapterContext): Promise<Partial<BackupPreAnalysis>> {
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];
    const warnings: string[] = [];
    let conversationsCount = 0;
    let messagesCount = 0;
    let attachmentsCount = 0;
    let mediaPostsCount = 0;

    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({
          path: entry.path,
          reason: sec.reason ?? 'Arquivo sensível bloqueado por política de segurança.',
        });
      }
    }

    const backendFiles = ctx.entries.filter(
      (e) => !detectSensitiveSecurityFile(e.path).blocked && isGrokBackendEntry(e.path)
    );
    for (const bf of backendFiles) {
      try {
        const text = await readZipEntryText(ctx.source, bf, ctx.limits);
        const parsed = JSON.parse(text) as {
          conversations?: GrokConversationItemRaw[];
          media_posts?: unknown[];
          assets?: unknown[];
        };
        if (Array.isArray(parsed.conversations)) {
          conversationsCount += parsed.conversations.length;
          for (const item of parsed.conversations) {
            const rawList = Array.isArray(item.responses)
              ? item.responses
              : Array.isArray(item.messages)
              ? item.messages
              : [];
            const responses = rawList.map(unwrapGrokResponse);
            messagesCount += responses.length;
            for (const r of responses) {
              attachmentsCount +=
                (Array.isArray(r.file_attachments) ? r.file_attachments.length : 0) +
                (Array.isArray(r.attachments) ? r.attachments.length : 0) +
                (Array.isArray(r.asset_ids) ? r.asset_ids.length : 0);
            }
          }
        }
        if (Array.isArray(parsed.media_posts)) {
          mediaPostsCount += parsed.media_posts.length;
        }
      } catch (err) {
        warnings.push(
          `Falha ao pré-analisar "${bf.path}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const nonJsonAssets = ctx.entries.filter(
      (e) => !detectSensitiveSecurityFile(e.path).blocked && !e.path.toLowerCase().endsWith('.json')
    );

    return {
      detectedOrigin: 'grok',
      detectedPlatforms: ['grok'],
      compatibleForAutoImport: backendFiles.length > 0,
      estimatedCounts: {
        conversations: conversationsCount,
        messages: messagesCount,
        notebooks: 0,
        notebookSources: 0,
        notebookArtifacts: 0,
        attachments: Math.max(attachmentsCount, nonJsonAssets.length),
        documents: mediaPostsCount,
      },
      securityIgnoredFiles,
      warnings,
    };
  },

  async extract(ctx: BackupAdapterContext): Promise<BackupExtractionResult> {
    const conversations: NormalizedConversation[] = [];
    const documents: NormalizedArchiveDocument[] = [];
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];
    const unrecognizedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const warnings: string[] = [];
    const errors: Array<{ itemKey: string; message: string }> = [];

    const attachmentByKey = new Map<string, NormalizedAttachmentRef>();
    const assetLookup = buildGrokAssetLookup(ctx.entries);

    // 1. Filtro de segurança explícito em TODAS as entradas do ZIP
    const safeEntries: ZipEntryMeta[] = [];
    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({
          path: entry.path,
          reason: sec.reason ?? 'Arquivo de autenticação/faturamento ignorado por segurança.',
        });
      } else {
        safeEntries.push(entry);
      }
    }

    const backendFiles = safeEntries.filter((e) => isGrokBackendEntry(e.path));

    for (const bf of backendFiles) {
      let parsed: Record<string, unknown>;
      try {
        const text = await readZipEntryText(ctx.source, bf, ctx.limits);
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch (err) {
        errors.push({
          itemKey: bf.path,
          message: `Erro ao interpretar "${bf.path}": ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      const rawConversations = Array.isArray(parsed.conversations)
        ? (parsed.conversations as GrokConversationItemRaw[])
        : [];

      for (let idx = 0; idx < rawConversations.length; idx++) {
        const item = rawConversations[idx];
        if (!item || typeof item !== 'object') continue;
        const convObj = item.conversation ?? item;
        const externalConversationId = String(
          convObj.id ?? convObj._id ?? makeDeterministicId('grok_conv', bf.path, String(idx))
        );
        const title =
          String(convObj.title ?? '').trim() || `Conversa Grok (${externalConversationId.slice(0, 8)})`;

        const rawResponsesList = Array.isArray(item.responses)
          ? item.responses
          : Array.isArray(item.messages)
          ? item.messages
          : [];
        const rawResponses = rawResponsesList.map(unwrapGrokResponse);

        // Construir mapa pai -> filhos para preservar árvore/ramos do Grok
        const byRespId = new Map<string, GrokResponseRaw>();
        const childrenByParent = new Map<string, string[]>();
        const respIdsInOrder: string[] = [];

        rawResponses.forEach((r, rIdx) => {
          const rid = String(r.response_id ?? r._id ?? r.id ?? `${externalConversationId}_r${rIdx}`);
          byRespId.set(rid, r);
          respIdsInOrder.push(rid);
          const pid = r.parent_response_id ?? r.parent_id ?? r.parent ?? null;
          if (pid) {
            const pKey = String(pid);
            const list = childrenByParent.get(pKey) ?? [];
            list.push(rid);
            childrenByParent.set(pKey, list);
          }
        });

        // Determinar ordem cronológica + parentesco preservando ramos
        const sortedIds = [...respIdsInOrder].sort((a, b) => {
          const ra = byRespId.get(a)!;
          const rb = byRespId.get(b)!;
          const ta = parseTimestampFlexible(ra.create_time ?? ra.created_at) ?? '';
          const tb = parseTimestampFlexible(rb.create_time ?? rb.created_at) ?? '';
          if (ta && tb && ta !== tb) return ta.localeCompare(tb);
          return respIdsInOrder.indexOf(a) - respIdsInOrder.indexOf(b);
        });

        const convAttachments: NormalizedAttachmentRef[] = [];
        const messages: NormalizedMessage[] = sortedIds.map((rid, mIdx) => {
          const r = byRespId.get(rid)!;
          const rawSender = r.sender ?? r.role ?? null;
          const role = normalizeGrokSender(rawSender);
          const parentId = r.parent_response_id ?? r.parent_id ?? r.parent ?? null;
          const declaredChildren = Array.isArray(r.children) ? r.children.map(String) : [];
          const computedChildren = childrenByParent.get(rid) ?? [];
          const childrenIds = Array.from(new Set([...declaredChildren, ...computedChildren]));
          const msgAttachments = extractGrokAttachmentsFromResponse(r, assetLookup, attachmentByKey);
          convAttachments.push(...msgAttachments);

          const text = String(r.message ?? r.content ?? r.text ?? '').trim();
          const parentSiblings = parentId ? childrenByParent.get(String(parentId)) ?? [rid] : [rid];
          const siblingIndex = Math.max(0, parentSiblings.indexOf(rid));
          const pathVal = r.path ? (Array.isArray(r.path) ? r.path.join('/') : String(r.path)) : null;

          return {
            externalMessageId: rid,
            parentMessageId: parentId ? String(parentId) : null,
            childrenIds,
            branchId: pathVal ?? (siblingIndex > 0 ? `alt-${siblingIndex}` : 'main'),
            siblingIndex,
            isActiveBranch: siblingIndex === 0,
            sequenceOrder: mIdx + 1,
            role,
            rawSender: rawSender ? String(rawSender) : null,
            authorName:
              role === 'user'
                ? 'Proprietário'
                : rawSender
                ? String(rawSender)
                : r.model
                ? String(r.model)
                : 'Grok',
            modelName: r.model ? String(r.model) : r.model_id ? String(r.model_id) : null,
            content: text || `[Resposta Grok com ${msgAttachments.length} anexo(s)]`,
            messageTimestamp: parseTimestampFlexible(r.create_time ?? r.created_at ?? r.update_time),
            originType: role === 'user' ? 'reported_in_conversation' : 'ai_generated',
            attachments: msgAttachments,
            rawMetadata: {
              path: pathVal,
              rawSender: rawSender ?? null,
              metadata: r.metadata ?? null,
            },
          };
        });

        const startedAt =
          parseTimestampFlexible(convObj.create_time ?? convObj.created_at) ??
          messages.find((m) => m.messageTimestamp)?.messageTimestamp ??
          null;
        const updatedAt = parseTimestampFlexible(convObj.update_time ?? convObj.updated_at) ?? startedAt;

        conversations.push({
          externalConversationId,
          sourcePlatform: 'grok',
          title,
          summary: typeof convObj.summary === 'string' ? convObj.summary : null,
          description: `Importado de "${bf.path}" (${messages.length} respostas Grok).`,
          modelName: convObj.model ? String(convObj.model) : null,
          currentNodeId: messages.length > 0 ? messages[messages.length - 1].externalMessageId : null,
          conversationStartedAt: startedAt,
          conversationUpdatedAt: updatedAt,
          originType: 'ai_generated',
          validationStatus: 'pending',
          privacyLevel: 'private',
          attachments: convAttachments,
          messages,
          rawMetadata: {
            sourceFile: bf.path,
            zipFilename: ctx.zipFilename,
            zipSha256: ctx.zipSha256,
          },
        });
      }

      // Media posts do Grok (ex.: 22 media posts)
      const mediaPosts = Array.isArray(parsed.media_posts)
        ? (parsed.media_posts as Array<Record<string, unknown>>)
        : [];
      for (let mpIdx = 0; mpIdx < mediaPosts.length; mpIdx++) {
        const mp = mediaPosts[mpIdx];
        if (!mp || typeof mp !== 'object') continue;
        const mpId = String(mp.id ?? mp._id ?? makeDeterministicId('grok_media', bf.path, String(mpIdx)));
        const assetKey = String(mp.asset_id ?? mp.media_url ?? mp.file_name ?? '');
        const zipMatch = assetKey ? assetLookup.get(assetKey) ?? null : null;
        if (zipMatch) {
          const dedupKey = `zip:${zipMatch.path}`;
          if (!attachmentByKey.has(dedupKey)) {
            attachmentByKey.set(dedupKey, {
              externalId: assetKey || mpId,
              zipEntryPath: zipMatch.path,
              filename: getBasename(zipMatch.path),
              mimeType: guessMimeTypeFromPath(zipMatch.path),
              sizeBytes: zipMatch.uncompressedSize,
              sha256Hash: null,
              storageObjectKey: null,
              sourcePlatform: 'grok',
            });
          }
        }
        documents.push({
          externalDocId: makeDeterministicId('grok_mp', mpId),
          sourcePlatform: 'grok',
          title: String(mp.prompt ?? mp.title ?? `Media Post Grok #${mpIdx + 1}`).slice(0, 200),
          documentType: 'grok_media_post',
          zipEntryPath: zipMatch?.path ?? bf.path,
          mimeType: zipMatch ? guessMimeTypeFromPath(zipMatch.path) : 'application/json',
          fileSizeBytes: zipMatch?.uncompressedSize ?? null,
          sha256Hash: null,
          storageObjectKey: null,
          originalContent: JSON.stringify(mp, null, 2),
          summary: typeof mp.prompt === 'string' ? mp.prompt.slice(0, 600) : 'Postagem de mídia gerada no Grok.',
          documentDate:
            parseTimestampFlexible(mp.create_time ?? mp.created_at)?.slice(0, 10) ??
            new Date().toISOString().slice(0, 10),
          originType: 'ai_generated',
          validationStatus: 'pending',
          privacyLevel: 'private',
          limitationNote: null,
        });
      }
    }

    // Indexar todos os assets binários presentes no ZIP sem duplicação
    for (const entry of safeEntries) {
      if (isGrokBackendEntry(entry.path)) continue;
      const base = getBasename(entry.path).toLowerCase();
      if (/\.(png|jpg|jpeg|webp|gif|pdf|mp4|mp3|wav|m4a|txt|md|csv)$/i.test(base)) {
        const dedupKey = `zip:${entry.path}`;
        if (!attachmentByKey.has(dedupKey)) {
          attachmentByKey.set(dedupKey, {
            externalId: base.replace(/\.[^.]+$/, '') || entry.path,
            zipEntryPath: entry.path,
            filename: getBasename(entry.path),
            mimeType: guessMimeTypeFromPath(entry.path),
            sizeBytes: entry.uncompressedSize,
            sha256Hash: null,
            storageObjectKey: null,
            sourcePlatform: 'grok',
          });
        }
      } else if (base.endsWith('.json')) {
        skippedFiles.push(entry.path);
      } else {
        unrecognizedFiles.push(entry.path);
      }
    }

    return {
      conversations,
      notebooks: [],
      documents,
      attachments: Array.from(attachmentByKey.values()),
      securityIgnoredFiles,
      unrecognizedFiles,
      skippedFiles,
      warnings,
      errors,
    };
  },
};
