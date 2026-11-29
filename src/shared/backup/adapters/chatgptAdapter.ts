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

interface ChatGptNode {
  id?: string;
  parent?: string | null;
  children?: string[];
  message?: {
    id?: string;
    author?: {
      role?: string;
      name?: string | null;
      metadata?: Record<string, unknown>;
    };
    create_time?: number | string | null;
    update_time?: number | string | null;
    content?: {
      content_type?: string;
      parts?: unknown[];
      text?: string;
      result?: string;
      thoughts?: Array<{ summary?: string; content?: string }>;
    };
    metadata?: {
      model_slug?: string;
      default_model_slug?: string;
      attachments?: Array<{
        id?: string;
        name?: string;
        mime_type?: string;
        mimeType?: string;
        size?: number;
      }>;
      [key: string]: unknown;
    };
  } | null;
}

interface ChatGptRawConversation {
  id?: string;
  conversation_id?: string;
  title?: string;
  create_time?: number | string | null;
  update_time?: number | string | null;
  current_node?: string | null;
  default_model_slug?: string | null;
  mapping?: Record<string, ChatGptNode>;
  [key: string]: unknown;
}

function getBasename(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function isConversationJsonPath(p: string): boolean {
  const base = getBasename(p).toLowerCase();
  return /^conversations(?:-\d+)?\.json$/.test(base);
}

function normalizeChatGptRole(role: string | undefined): NormalizedMessage['role'] {
  if (role === 'user') return 'user';
  if (role === 'assistant') return 'assistant';
  if (role === 'system') return 'system';
  return 'tool';
}

function extractMessageTextAndAssetPointers(
  content:
    | (NonNullable<ChatGptNode['message']>['content'])
    | undefined
): { text: string; pointerIds: string[] } {
  const pointerIds: string[] = [];
  if (!content) return { text: '', pointerIds };

  const textParts: string[] = [];
  if (typeof content.text === 'string' && content.text.trim()) {
    textParts.push(content.text);
  }
  if (typeof content.result === 'string' && content.result.trim()) {
    textParts.push(content.result);
  }
  if (Array.isArray(content.thoughts)) {
    for (const t of content.thoughts) {
      const piece = [t.summary, t.content].filter(Boolean).join(': ');
      if (piece.trim()) textParts.push(`[Raciocínio] ${piece}`);
    }
  }

  if (Array.isArray(content.parts)) {
    for (const part of content.parts) {
      if (typeof part === 'string') {
        if (part.length > 0) textParts.push(part);
      } else if (part && typeof part === 'object') {
        const obj = part as Record<string, unknown>;
        if (typeof obj.text === 'string' && obj.text.length > 0) {
          textParts.push(obj.text);
        }
        if (typeof obj.asset_pointer === 'string') {
          pointerIds.push(obj.asset_pointer);
          textParts.push(`[Anexo: ${obj.asset_pointer}]`);
        }
        if (
          obj.image_asset_pointer &&
          typeof obj.image_asset_pointer === 'object' &&
          typeof (obj.image_asset_pointer as Record<string, unknown>).asset_pointer === 'string'
        ) {
          const ptr = String((obj.image_asset_pointer as Record<string, unknown>).asset_pointer);
          pointerIds.push(ptr);
          textParts.push(`[Imagem: ${ptr}]`);
        }
      }
    }
  }

  return { text: textParts.join('\n').trim(), pointerIds };
}

function buildActiveNodeSet(
  mapping: Record<string, ChatGptNode>,
  currentNodeId: string | null
): Set<string> {
  const active = new Set<string>();
  let cursor = currentNodeId;
  const visited = new Set<string>();
  while (cursor && mapping[cursor] && !visited.has(cursor)) {
    visited.add(cursor);
    active.add(cursor);
    cursor = mapping[cursor].parent ?? null;
  }
  return active;
}

function buildEntryLookupByAssetName(entries: ZipEntryMeta[]): Map<string, ZipEntryMeta> {
  const byFileId = new Map<string, ZipEntryMeta>();
  for (const e of entries) {
    if (detectSensitiveSecurityFile(e.path).blocked) continue;
    const base = getBasename(e.path);
    byFileId.set(base, e);
    byFileId.set(e.path, e);

    const fileIdPrefix = base.match(/^(file[-_][a-zA-Z0-9]+)/);
    if (fileIdPrefix) {
      byFileId.set(fileIdPrefix[1], e);
      const restName = base.slice(fileIdPrefix[1].length).replace(/^[-_]+/, '');
      if (restName && !byFileId.has(restName)) {
        byFileId.set(restName, e);
      }
    }

    const fullStemMatch = base.match(/^(file-[a-zA-Z0-9_-]+)/);
    if (fullStemMatch && !byFileId.has(fullStemMatch[1])) {
      byFileId.set(fullStemMatch[1], e);
    }

    const sedMatch = base.match(/^(sediment:\/\/[a-zA-Z0-9_-]+)/);
    if (sedMatch) {
      byFileId.set(sedMatch[1], e);
    }
  }
  return byFileId;
}

function findEntryForAsset(
  lookup: Map<string, ZipEntryMeta>,
  entries: ZipEntryMeta[],
  candidates: Array<string | null | undefined>
): ZipEntryMeta | null {
  for (const c of candidates) {
    if (!c) continue;
    const exact = lookup.get(c);
    if (exact) return exact;
  }
  for (const c of candidates) {
    if (!c || c.length < 4) continue;
    const found = entries.find((e) => {
      if (detectSensitiveSecurityFile(e.path).blocked) return false;
      const base = getBasename(e.path);
      return base.startsWith(`${c}-`) || base.startsWith(`${c}_`);
    });
    if (found) return found;
  }
  return null;
}

function parseSummariesMap(rawText: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawText) return map;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const cid = String(obj.conversation_id ?? obj.id ?? '');
          const sum = String(obj.summary ?? obj.text ?? '').trim();
          if (cid && sum) map.set(cid, sum);
        }
      }
    } else if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) {
          map.set(k, v.trim());
        } else if (v && typeof v === 'object') {
          const sum = String((v as Record<string, unknown>).summary ?? '').trim();
          if (sum) map.set(k, sum);
        }
      }
    }
  } catch {
    // JSON auxiliar opcional inválido não bloqueia exportação
  }
  return map;
}

function parseAssetFileNamesMap(rawText: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawText) return map;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') {
          map.set(k, v);
        } else if (v && typeof v === 'object') {
          const name = (v as Record<string, unknown>).file_name ?? (v as Record<string, unknown>).filename;
          if (typeof name === 'string') map.set(k, name);
        }
      }
    } else if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const id = String(obj.asset_pointer ?? obj.id ?? obj.file_id ?? '');
          const name = String(obj.file_name ?? obj.filename ?? obj.name ?? '');
          if (id && name) map.set(id, name);
        }
      }
    }
  } catch {
    // Opcional
  }
  return map;
}

export const chatgptAdapter: BackupPlatformAdapter = {
  id: 'chatgpt',
  label: 'ChatGPT (OpenAI)',
  readyForAutoParse: true,
  version: 'chatgpt-zip-v2',

  async analyze(ctx: BackupAdapterContext): Promise<Partial<BackupPreAnalysis>> {
    const convFiles = ctx.entries
      .filter((e) => isConversationJsonPath(e.path))
      .sort((a, b) => a.path.localeCompare(b.path));

    let conversationsCount = 0;
    let messagesCount = 0;
    let attachmentsCount = 0;
    const warnings: string[] = [];
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];

    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({ path: entry.path, reason: sec.reason ?? 'Arquivo sensível bloqueado.' });
      }
    }

    for (const fileEntry of convFiles) {
      try {
        const text = await readZipEntryText(ctx.source, fileEntry, ctx.limits);
        const parsed = JSON.parse(text) as unknown;
        if (Array.isArray(parsed)) {
          conversationsCount += parsed.length;
          for (const item of parsed as ChatGptRawConversation[]) {
            if (item && item.mapping && typeof item.mapping === 'object') {
              for (const node of Object.values(item.mapping)) {
                if (node?.message) {
                  messagesCount += 1;
                  if (Array.isArray(node.message.metadata?.attachments)) {
                    attachmentsCount += node.message.metadata.attachments.length;
                  }
                }
              }
            }
          }
        }
      } catch (err) {
        warnings.push(
          `Aviso ao pré-analisar "${fileEntry.path}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const assetEntries = ctx.entries.filter(
      (e) =>
        !isConversationJsonPath(e.path) &&
        !e.path.toLowerCase().endsWith('.json') &&
        !e.path.toLowerCase().endsWith('.html')
    );
    attachmentsCount = Math.max(attachmentsCount, assetEntries.length);

    return {
      detectedOrigin: 'chatgpt',
      detectedPlatforms: ['chatgpt'],
      compatibleForAutoImport: true,
      estimatedCounts: {
        conversations: conversationsCount,
        messages: messagesCount,
        notebooks: 0,
        notebookSources: 0,
        notebookArtifacts: 0,
        attachments: attachmentsCount,
        documents: ctx.entries.some((e) => getBasename(e.path) === 'library_files.json') ? 1 : 0,
      },
      securityIgnoredFiles,
      warnings,
    };
  },

  async extract(ctx: BackupAdapterContext): Promise<BackupExtractionResult> {
    const conversations: NormalizedConversation[] = [];
    const documents: NormalizedArchiveDocument[] = [];
    const attachments: NormalizedAttachmentRef[] = [];
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];
    const unrecognizedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const warnings: string[] = [];
    const errors: Array<{ itemKey: string; message: string }> = [];

    const entryLookup = buildEntryLookupByAssetName(ctx.entries);

    // Ler arquivos auxiliares opcionais
    const summariesEntry = ctx.entries.find((e) => getBasename(e.path) === 'conversation_summaries.json');
    const summariesMap = parseSummariesMap(
      summariesEntry ? await readZipEntryText(ctx.source, summariesEntry, ctx.limits).catch(() => null) : null
    );

    const assetMapEntry = ctx.entries.find(
      (e) => getBasename(e.path) === 'conversation_asset_file_names.json'
    );
    const assetFileNames = parseAssetFileNamesMap(
      assetMapEntry ? await readZipEntryText(ctx.source, assetMapEntry, ctx.limits).catch(() => null) : null
    );

    const convFiles = ctx.entries
      .filter((e) => isConversationJsonPath(e.path))
      .sort((a, b) => a.path.localeCompare(b.path));

    const attachmentDedup = new Set<string>();
    const matchedZipPaths = new Set<string>();

    for (const convFile of convFiles) {
      let parsed: unknown;
      try {
        const text = await readZipEntryText(ctx.source, convFile, ctx.limits);
        parsed = JSON.parse(text);
      } catch (err) {
        errors.push({
          itemKey: convFile.path,
          message: `Falha ao ler "${convFile.path}": ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      if (!Array.isArray(parsed)) {
        errors.push({
          itemKey: convFile.path,
          message: `Estrutura inesperada em "${convFile.path}": esperado array de conversas.`,
        });
        continue;
      }

      for (let idx = 0; idx < parsed.length; idx++) {
        const raw = parsed[idx] as ChatGptRawConversation;
        if (!raw || typeof raw !== 'object') continue;

        const externalConversationId = String(
          raw.conversation_id ?? raw.id ?? makeDeterministicId('cgpt_conv', convFile.path, String(idx))
        );
        const title = String(raw.title ?? '').trim() || `Conversa ChatGPT (${externalConversationId.slice(0, 8)})`;
        const currentNodeId = raw.current_node ? String(raw.current_node) : null;
        const mapping = raw.mapping && typeof raw.mapping === 'object' ? raw.mapping : {};
        const activeSet = buildActiveNodeSet(mapping, currentNodeId);

        // Construir travessia preservando árvore completa (ramos alternativos nunca são achatados)
        const allNodeIds = Object.keys(mapping);
        const childMap = new Map<string, string[]>();
        const roots: string[] = [];

        for (const nodeId of allNodeIds) {
          const node = mapping[nodeId];
          const children = Array.isArray(node?.children) ? node.children.map(String) : [];
          childMap.set(nodeId, children);
          if (!node?.parent || !mapping[String(node.parent)]) {
            roots.push(nodeId);
          }
        }

        const orderedNodeIds: string[] = [];
        const visited = new Set<string>();
        const branchDepthInfo = new Map<string, { branchId: string; siblingIndex: number }>();

        const walk = (nodeId: string, branchId: string, siblingIndex: number) => {
          if (visited.has(nodeId) || !mapping[nodeId]) return;
          visited.add(nodeId);
          orderedNodeIds.push(nodeId);
          branchDepthInfo.set(nodeId, { branchId, siblingIndex });

          const children = childMap.get(nodeId) ?? [];
          children.forEach((childId, cIdx) => {
            const childBranch =
              children.length > 1
                ? activeSet.has(childId)
                  ? `${branchId}`
                  : `${branchId}:alt-${cIdx}`
                : branchId;
            walk(childId, childBranch, cIdx);
          });
        };

        roots.forEach((rId, rIdx) => walk(rId, `root-${rIdx}`, rIdx));
        for (const nodeId of allNodeIds) {
          if (!visited.has(nodeId)) {
            walk(nodeId, `orphan-${nodeId.slice(0, 8)}`, 0);
          }
        }

        // Mapear nós que efetivamente têm conteúdo ou anexos (preservando ancestralidade caso nó raiz seja vazio)
        const keptIds = new Set<string>();
        const nearestKeptParent = (startParent: string | null | undefined): string | null => {
          let cursor = startParent ? String(startParent) : null;
          const seen = new Set<string>();
          while (cursor && !seen.has(cursor)) {
            seen.add(cursor);
            if (keptIds.has(cursor)) return cursor;
            cursor = mapping[cursor]?.parent ?? null;
          }
          return null;
        };

        const rawMessages: NormalizedMessage[] = [];
        const convAttachments: NormalizedAttachmentRef[] = [];

        // Primeiro determinar quais nós têm conteúdo/anexos
        const preliminaryKeep = new Set<string>();
        for (const nodeId of orderedNodeIds) {
          const msg = mapping[nodeId]?.message;
          if (!msg) continue;
          const { text, pointerIds } = extractMessageTextAndAssetPointers(msg.content);
          const hasMetaAtt = Array.isArray(msg.metadata?.attachments) && msg.metadata!.attachments.length > 0;
          if (text.length > 0 || pointerIds.length > 0 || hasMetaAtt) {
            preliminaryKeep.add(nodeId);
          }
        }

        let seq = 0;
        for (const nodeId of orderedNodeIds) {
          if (!preliminaryKeep.has(nodeId)) continue;
          const node = mapping[nodeId];
          const msg = node?.message;
          if (!msg) continue;

          seq += 1;
          keptIds.add(nodeId);
          const { text, pointerIds } = extractMessageTextAndAssetPointers(msg.content);
          const msgAttachments: NormalizedAttachmentRef[] = [];
          const msgAttachmentKeys = new Set<string>();
          const pushMsgAttachment = (ref: NormalizedAttachmentRef) => {
            const key = ref.zipEntryPath ? `zip:${ref.zipEntryPath}` : `ext:${ref.externalId}`;
            if (msgAttachmentKeys.has(key)) return;
            msgAttachmentKeys.add(key);
            msgAttachments.push(ref);
            convAttachments.push(ref);
            if (!attachmentDedup.has(ref.externalId)) {
              attachmentDedup.add(ref.externalId);
              attachments.push(ref);
            }
          };

          const metaAtts = Array.isArray(msg.metadata?.attachments) ? msg.metadata!.attachments : [];
          for (const att of metaAtts) {
            const attId = String(att.id ?? att.name ?? makeDeterministicId('att', externalConversationId, nodeId));
            const mappedName = assetFileNames.get(attId) ?? att.name ?? attId;
            const zipMatch = findEntryForAsset(entryLookup, ctx.entries, [attId, mappedName, att.name]);
            if (zipMatch) matchedZipPaths.add(zipMatch.path);
            pushMsgAttachment({
              externalId: attId,
              zipEntryPath: zipMatch?.path ?? null,
              filename: mappedName,
              mimeType: att.mime_type ?? att.mimeType ?? guessMimeTypeFromPath(mappedName),
              sizeBytes: typeof att.size === 'number' ? att.size : zipMatch?.uncompressedSize ?? null,
              sha256Hash: null,
              storageObjectKey: null,
              sourcePlatform: 'chatgpt',
            });
          }

          for (const ptr of pointerIds) {
            const cleanId = ptr.replace(/^(file-service|sediment):\/\//, '');
            const mappedName = assetFileNames.get(ptr) ?? assetFileNames.get(cleanId) ?? cleanId;
            const zipMatch = findEntryForAsset(entryLookup, ctx.entries, [ptr, cleanId, mappedName]);
            if (zipMatch) matchedZipPaths.add(zipMatch.path);
            pushMsgAttachment({
              externalId: cleanId,
              zipEntryPath: zipMatch?.path ?? null,
              filename: mappedName,
              mimeType: guessMimeTypeFromPath(zipMatch?.path ?? mappedName),
              sizeBytes: zipMatch?.uncompressedSize ?? null,
              sha256Hash: null,
              storageObjectKey: null,
              sourcePlatform: 'chatgpt',
            });
          }

          const bInfo = branchDepthInfo.get(nodeId) ?? { branchId: 'root-0', siblingIndex: 0 };
          const role = normalizeChatGptRole(msg.author?.role);
          const modelName =
            (msg.metadata?.model_slug as string | undefined) ??
            (msg.metadata?.default_model_slug as string | undefined) ??
            raw.default_model_slug ??
            null;

          rawMessages.push({
            externalMessageId: String(msg.id ?? nodeId),
            parentMessageId: nearestKeptParent(node.parent),
            childrenIds: (childMap.get(nodeId) ?? []).filter((c) => preliminaryKeep.has(c)),
            branchId: bInfo.branchId,
            siblingIndex: bInfo.siblingIndex,
            isActiveBranch: activeSet.size === 0 ? true : activeSet.has(nodeId),
            sequenceOrder: seq,
            role,
            rawSender: msg.author?.role ?? null,
            authorName: msg.author?.name ?? (role === 'assistant' ? 'ChatGPT' : null),
            modelName: modelName ? String(modelName) : null,
            content: text || `[Mensagem com ${msgAttachments.length} anexo(s)]`,
            messageTimestamp: parseTimestampFlexible(msg.create_time ?? msg.update_time),
            originType: role === 'user' ? 'reported_in_conversation' : 'ai_generated',
            attachments: msgAttachments,
            rawMetadata: {
              nodeId,
              rawParentId: node.parent ?? null,
              contentType: msg.content?.content_type ?? null,
            },
          });
        }

        const startedAt =
          parseTimestampFlexible(raw.create_time) ??
          rawMessages.find((m) => m.messageTimestamp)?.messageTimestamp ??
          null;
        const updatedAt = parseTimestampFlexible(raw.update_time) ?? startedAt;

        conversations.push({
          externalConversationId,
          sourcePlatform: 'chatgpt',
          title,
          summary: summariesMap.get(externalConversationId) ?? null,
          description: `Importado de "${convFile.path}" (${rawMessages.length} mensagens, ramos preservados).`,
          modelName: raw.default_model_slug ? String(raw.default_model_slug) : null,
          currentNodeId,
          conversationStartedAt: startedAt,
          conversationUpdatedAt: updatedAt,
          originType: 'ai_generated',
          validationStatus: 'pending',
          privacyLevel: 'private',
          attachments: convAttachments,
          messages: rawMessages,
          rawMetadata: {
            sourceFile: convFile.path,
            zipFilename: ctx.zipFilename,
            zipSha256: ctx.zipSha256,
            currentNodeId,
            totalNodes: allNodeIds.length,
          },
        });
      }
    }

    // Preservar arquivos de biblioteca / manifestos auxiliares relevantes como documentos rastreáveis
    const auxiliaryJsonDocs = [
      'library_files.json',
      'shared_conversations.json',
      'export_manifest.json',
      'user.json',
    ];
    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({
          path: entry.path,
          reason: sec.reason ?? 'Arquivo sensível bloqueado por política de segurança.',
        });
        continue;
      }

      const base = getBasename(entry.path).toLowerCase();
      if (isConversationJsonPath(entry.path)) continue;
      if (base === 'conversation_asset_file_names.json' || base === 'conversation_summaries.json') {
        skippedFiles.push(entry.path);
        continue;
      }

      if (auxiliaryJsonDocs.includes(base)) {
        try {
          const text = await readZipEntryText(ctx.source, entry, ctx.limits);
          documents.push({
            externalDocId: makeDeterministicId('cgpt_meta', entry.path),
            sourcePlatform: 'chatgpt',
            title: `ChatGPT — ${base}`,
            documentType: `chatgpt_${base.replace(/\.json$/, '')}`,
            zipEntryPath: entry.path,
            mimeType: 'application/json',
            fileSizeBytes: entry.uncompressedSize,
            sha256Hash: null,
            storageObjectKey: null,
            originalContent: text,
            summary: `Metadado auxiliar extraído do backup ChatGPT (${entry.path}).`,
            documentDate: new Date().toISOString().slice(0, 10),
            originType: 'extracted_from_document',
            validationStatus: 'pending',
            privacyLevel: 'private',
            limitationNote: null,
          });
        } catch (err) {
          warnings.push(`Não foi possível ler "${entry.path}": ${err instanceof Error ? err.message : String(err)}`);
        }
        continue;
      }

      // Arquivos binários/anexos presentes no ZIP
      const isBinaryAsset = /\.(png|jpg|jpeg|webp|gif|svg|bmp|heic|pdf|docx|pptx|xlsx|xls|rtf|mp3|wav|m4a|ogg|mp4|csv|tsv|txt|md)$/i.test(base);
      if (isBinaryAsset && !matchedZipPaths.has(entry.path)) {
        const refId = base.match(/^(file[-_][a-zA-Z0-9]+)/)?.[1] ?? entry.path;
        if (!attachmentDedup.has(refId)) {
          attachmentDedup.add(refId);
          attachments.push({
            externalId: refId,
            zipEntryPath: entry.path,
            filename: getBasename(entry.path),
            mimeType: guessMimeTypeFromPath(entry.path),
            sizeBytes: entry.uncompressedSize,
            sha256Hash: null,
            storageObjectKey: null,
            sourcePlatform: 'chatgpt',
          });
        }
      } else {
        unrecognizedFiles.push(entry.path);
      }
    }

    return {
      conversations,
      notebooks: [],
      documents,
      attachments,
      securityIgnoredFiles,
      unrecognizedFiles,
      skippedFiles,
      warnings,
      errors,
    };
  },
};
