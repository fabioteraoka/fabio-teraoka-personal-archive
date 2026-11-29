import { makeDeterministicId } from '../firestoreChunking.ts';
import { readZipEntryText } from '../zipReader.ts';
import { detectSensitiveSecurityFile } from '../zipSecurity.ts';
import type {
  BackupPreAnalysis,
  NormalizedAttachmentRef,
  NormalizedConversation,
  NormalizedMessage,
  NormalizedNotebook,
  NormalizedNotebookArtifact,
  NormalizedNotebookSource,
  ZipEntryMeta,
} from '../types.ts';
import {
  guessMimeTypeFromPath,
  parseTimestampFlexible,
  stripHtmlSafely,
  type BackupAdapterContext,
  type BackupExtractionResult,
  type BackupPlatformAdapter,
} from './types.ts';

function getBasename(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function isGeminiPath(entryPath: string): boolean {
  const lower = entryPath.toLowerCase();
  return (
    /(^|\/)(gemini|gemini apps|apps do gemini|bard)(\/|$)/i.test(lower) ||
    /minha atividade\/gemini/i.test(lower) ||
    /minha atividade\/apps do gemini/i.test(lower) ||
    /my activity\/gemini/i.test(lower) ||
    /gemini.*(activity|atividade|conversation|chat)/i.test(lower)
  );
}

function parseNotebookPath(entryPath: string): {
  isNotebookLm: boolean;
  notebookKey: string;
  notebookTitle: string;
  subPath: string;
  folderPath: string;
} | null {
  const parts = entryPath.split('/').filter(Boolean);
  const nlmIdx = parts.findIndex((p) => p.toLowerCase() === 'notebooklm');
  if (nlmIdx === -1) return null;

  let rest = parts.slice(nlmIdx + 1);
  if (rest.length === 0) return null;

  let prefixDepth = nlmIdx + 2;
  if (
    rest.length >= 2 &&
    (rest[0].toLowerCase() === 'notebooks' || rest[0].toLowerCase() === 'cadernos')
  ) {
    rest = rest.slice(1);
    prefixDepth += 1;
  }

  // Caso Takeout/NotebookLM/<Notebook Folder>/... ou Takeout/NotebookLM/Notebooks/<Notebook Folder>/...
  const folderOrFile = rest[0];
  const notebookTitle = folderOrFile.replace(/\.(json|html|htm|txt|md)$/i, '').trim() || 'Caderno NotebookLM';
  const notebookKey = rest.length === 1 ? notebookTitle.toLowerCase() : folderOrFile.toLowerCase();
  const subPath = rest.length > 1 ? rest.slice(1).join('/') : folderOrFile;
  const folderPath = parts.slice(0, Math.min(parts.length, prefixDepth)).join('/');

  return {
    isNotebookLm: true,
    notebookKey,
    notebookTitle,
    subPath,
    folderPath,
  };
}

function isTakeoutArchiveMetadata(entryPath: string): boolean {
  const base = getBasename(entryPath).toLowerCase();
  return (
    base === 'archive_browser.html' ||
    base === 'index.html' ||
    base === '.ds_store' ||
    base === 'thumbs.db'
  );
}

function isTextExtractableExtension(entryPath: string): boolean {
  return /\.(json|txt|md|markdown|csv|html|htm|xml)$/i.test(entryPath);
}

function detectNotebookSourceType(
  entryPath: string
): NormalizedNotebookSource['sourceType'] {
  const lower = entryPath.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.pptx') || lower.endsWith('.ppt')) return 'pptx';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.txt') || lower.endsWith('.csv')) return 'text';
  if (/\.(mp3|wav|m4a|ogg|aac)$/i.test(lower)) return 'audio';
  return 'other';
}

function isArtifactSubPath(subPath: string, entryPath: string): boolean {
  const lower = `${subPath} ${entryPath}`.toLowerCase();
  return (
    /(^|\/)(notes?|artifacts?|studio|outputs?|summaries|audio_overviews?|generated)(\/|$)/i.test(lower) ||
    /(study[-_ ]?guide|briefing[-_ ]?doc|faq|timeline|audio[-_ ]?overview)/i.test(lower)
  );
}

function parseGeminiConversationsFromJson(
  rawJson: unknown,
  entryPath: string
): NormalizedConversation[] {
  const conversations: NormalizedConversation[] = [];
  const items = Array.isArray(rawJson)
    ? rawJson
    : rawJson && typeof rawJson === 'object' && Array.isArray((rawJson as Record<string, unknown>).conversations)
    ? ((rawJson as Record<string, unknown>).conversations as unknown[])
    : rawJson && typeof rawJson === 'object'
    ? [rawJson]
    : [];

  // Formato 1: MyActivity JSON do Gemini Apps ([{ header: "Gemini Apps", title: "Solicitou ...", time: "...", safeHtmlItem: [...] }])
  const isMyActivityArray =
    Array.isArray(items) &&
    items.some(
      (i) =>
        i &&
        typeof i === 'object' &&
        ('time' in i || 'title' in i) &&
        ('safeHtmlItem' in i || 'subtitles' in i || 'products' in i)
    );

  if (isMyActivityArray) {
    const msgs: NormalizedMessage[] = [];
    let firstTs: string | null = null;
    items.forEach((rawItem, idx) => {
      if (!rawItem || typeof rawItem !== 'object') return;
      const obj = rawItem as Record<string, unknown>;
      const ts = parseTimestampFlexible(obj.time ?? obj.timestamp ?? obj.created_at);
      if (!firstTs && ts) firstTs = ts;
      const promptText = String(obj.title ?? '')
        .replace(/^(Prompted|Solicitou)\s+/i, '')
        .trim();

      if (promptText) {
        msgs.push({
          externalMessageId: makeDeterministicId('gem_u', entryPath, String(idx)),
          parentMessageId: msgs.length > 0 ? msgs[msgs.length - 1].externalMessageId : null,
          childrenIds: [],
          branchId: 'main',
          siblingIndex: 0,
          isActiveBranch: true,
          sequenceOrder: msgs.length + 1,
          role: 'user',
          rawSender: 'user',
          authorName: 'Proprietário',
          modelName: null,
          content: promptText,
          messageTimestamp: ts,
          originType: 'reported_in_conversation',
          attachments: [],
        });
      }

      const safeHtml = Array.isArray(obj.safeHtmlItem) ? obj.safeHtmlItem : [];
      const respParts = safeHtml
        .map((h) =>
          h && typeof h === 'object' && typeof (h as Record<string, unknown>).html === 'string'
            ? stripHtmlSafely(String((h as Record<string, unknown>).html))
            : ''
        )
        .filter(Boolean);

      if (respParts.length > 0) {
        const respId = makeDeterministicId('gem_a', entryPath, String(idx));
        const prev = msgs[msgs.length - 1];
        if (prev) prev.childrenIds.push(respId);
        msgs.push({
          externalMessageId: respId,
          parentMessageId: prev ? prev.externalMessageId : null,
          childrenIds: [],
          branchId: 'main',
          siblingIndex: 0,
          isActiveBranch: true,
          sequenceOrder: msgs.length + 1,
          role: 'assistant',
          rawSender: 'gemini',
          authorName: 'Gemini',
          modelName: 'gemini',
          content: respParts.join('\n\n'),
          messageTimestamp: ts,
          originType: 'ai_generated',
          attachments: [],
        });
      }
    });

    if (msgs.length > 0) {
      conversations.push({
        externalConversationId: makeDeterministicId('gemini_conv', entryPath),
        sourcePlatform: 'gemini',
        title: `Gemini — ${getBasename(entryPath).replace(/\.[^.]+$/, '')}`,
        summary: null,
        description: `Conversas/atividades Gemini extraídas de "${entryPath}".`,
        modelName: 'gemini',
        currentNodeId: msgs[msgs.length - 1].externalMessageId,
        conversationStartedAt: firstTs,
        conversationUpdatedAt: msgs[msgs.length - 1].messageTimestamp ?? firstTs,
        originType: 'ai_generated',
        validationStatus: 'pending',
        privacyLevel: 'private',
        attachments: [],
        messages: msgs,
        rawMetadata: { sourceFile: entryPath },
      });
    }
    return conversations;
  }

  // Formato 2: Objetos explícitos de conversa Gemini ({ id, title, messages/turns: [...] })
  items.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== 'object') return;
    const obj = rawItem as Record<string, unknown>;
    const rawTurns = Array.isArray(obj.messages)
      ? obj.messages
      : Array.isArray(obj.turns)
      ? obj.turns
      : Array.isArray(obj.entries)
      ? obj.entries
      : null;

    if (!rawTurns || rawTurns.length === 0) return;

    const extConvId = String(obj.id ?? obj.conversation_id ?? makeDeterministicId('gem_c', entryPath, String(idx)));
    const msgs: NormalizedMessage[] = [];
    for (let tIdx = 0; tIdx < rawTurns.length; tIdx++) {
      const turn = rawTurns[tIdx];
      if (!turn || typeof turn !== 'object') continue;
      const tObj = turn as Record<string, unknown>;
      const rawRole = String(tObj.role ?? tObj.author ?? tObj.sender ?? 'user').toLowerCase();
      const role: NormalizedMessage['role'] =
        rawRole.includes('model') || rawRole.includes('assistant') || rawRole.includes('gemini') || rawRole.includes('bot')
          ? 'assistant'
          : rawRole === 'system'
          ? 'system'
          : 'user';
      const content = String(tObj.content ?? tObj.text ?? tObj.prompt ?? tObj.response ?? '').trim();
      if (!content) continue;
      const mid = String(tObj.id ?? makeDeterministicId('gem_m', extConvId, String(tIdx)));
      const prev = msgs[msgs.length - 1];
      if (prev) prev.childrenIds.push(mid);
      msgs.push({
        externalMessageId: mid,
        parentMessageId: prev ? prev.externalMessageId : null,
        childrenIds: [],
        branchId: 'main',
        siblingIndex: 0,
        isActiveBranch: true,
        sequenceOrder: msgs.length + 1,
        role,
        rawSender: rawRole,
        authorName: role === 'user' ? 'Proprietário' : 'Gemini',
        modelName: typeof tObj.model === 'string' ? tObj.model : 'gemini',
        content,
        messageTimestamp: parseTimestampFlexible(tObj.timestamp ?? tObj.create_time ?? tObj.time),
        originType: role === 'user' ? 'reported_in_conversation' : 'ai_generated',
        attachments: [],
      });
    }

    if (msgs.length > 0) {
      conversations.push({
        externalConversationId: extConvId,
        sourcePlatform: 'gemini',
        title: String(obj.title ?? '').trim() || `Conversa Gemini #${idx + 1}`,
        summary: typeof obj.summary === 'string' ? obj.summary : null,
        description: `Conversa Gemini extraída de "${entryPath}".`,
        modelName: 'gemini',
        currentNodeId: msgs[msgs.length - 1].externalMessageId,
        conversationStartedAt: parseTimestampFlexible(obj.create_time ?? obj.created_at) ?? msgs[0].messageTimestamp,
        conversationUpdatedAt: parseTimestampFlexible(obj.update_time ?? obj.updated_at) ?? msgs[msgs.length - 1].messageTimestamp,
        originType: 'ai_generated',
        validationStatus: 'pending',
        privacyLevel: 'private',
        attachments: [],
        messages: msgs,
        rawMetadata: { sourceFile: entryPath },
      });
    }
  });

  return conversations;
}

function parseGeminiConversationsFromHtml(html: string, entryPath: string): NormalizedConversation[] {
  // Extração segura sem execução de HTML/scripts: reconhece blocos .outer-cell ou texto estruturado do Takeout
  const cellBlocks = html.split(/<div class="outer-cell[^"]*">/i).slice(1);
  if (cellBlocks.length > 0) {
    const msgs: NormalizedMessage[] = [];
    for (let i = 0; i < cellBlocks.length; i++) {
      const clean = stripHtmlSafely(cellBlocks[i]);
      if (!clean) continue;
      const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) continue;
      const mid = makeDeterministicId('gem_html_m', entryPath, String(i));
      const prev = msgs[msgs.length - 1];
      if (prev) prev.childrenIds.push(mid);
      const isPrompt = /^(Prompted|Solicitou)\b/i.test(lines[0]) || /^(Prompted|Solicitou)\b/i.test(lines[1] ?? '');
      msgs.push({
        externalMessageId: mid,
        parentMessageId: prev ? prev.externalMessageId : null,
        childrenIds: [],
        branchId: 'main',
        siblingIndex: 0,
        isActiveBranch: true,
        sequenceOrder: msgs.length + 1,
        role: isPrompt ? 'user' : 'assistant',
        rawSender: isPrompt ? 'user' : 'gemini',
        authorName: isPrompt ? 'Proprietário' : 'Gemini',
        modelName: 'gemini',
        content: clean,
        messageTimestamp: null,
        originType: isPrompt ? 'reported_in_conversation' : 'ai_generated',
        attachments: [],
      });
    }
    if (msgs.length > 0) {
      return [
        {
          externalConversationId: makeDeterministicId('gemini_html', entryPath),
          sourcePlatform: 'gemini',
          title: `Gemini — ${getBasename(entryPath).replace(/\.[^.]+$/, '')}`,
          summary: null,
          description: `Registro HTML do Gemini no Takeout (${entryPath}).`,
          modelName: 'gemini',
          currentNodeId: msgs[msgs.length - 1].externalMessageId,
          conversationStartedAt: null,
          conversationUpdatedAt: null,
          originType: 'ai_generated',
          validationStatus: 'pending',
          privacyLevel: 'private',
          attachments: [],
          messages: msgs,
          rawMetadata: { sourceFile: entryPath, format: 'html_text_stripped' },
        },
      ];
    }
  }
  return [];
}

export const takeoutAdapter: BackupPlatformAdapter = {
  id: 'google_takeout',
  label: 'Google Takeout (Gemini e NotebookLM)',
  readyForAutoParse: true,
  version: 'takeout-zip-v2',

  async analyze(ctx: BackupAdapterContext): Promise<Partial<BackupPreAnalysis>> {
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];
    const unrecognizedFiles: string[] = [];
    const warnings: string[] = [];

    const notebookKeys = new Set<string>();
    let notebookSources = 0;
    let notebookArtifacts = 0;
    let attachments = 0;
    let geminiFilesCount = 0;
    let estimatedGeminiConversations = 0;
    let estimatedGeminiMessages = 0;
    let hasGemini = false;
    let hasNotebookLm = false;

    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({
          path: entry.path,
          reason: sec.reason ?? 'Arquivo sensível bloqueado.',
        });
        continue;
      }

      if (isTakeoutArchiveMetadata(entry.path)) continue;

      const nlm = parseNotebookPath(entry.path);
      if (nlm) {
        hasNotebookLm = true;
        notebookKeys.add(nlm.notebookKey);
        if (isArtifactSubPath(nlm.subPath, entry.path)) {
          notebookArtifacts += 1;
        } else {
          notebookSources += 1;
        }
        if (!isTextExtractableExtension(entry.path)) {
          attachments += 1;
        }
        continue;
      }

      if (isGeminiPath(entry.path)) {
        hasGemini = true;
        geminiFilesCount += 1;
        if (entry.path.toLowerCase().endsWith('.json') && entry.uncompressedSize <= 25 * 1024 * 1024) {
          try {
            const txt = await readZipEntryText(ctx.source, entry, ctx.limits);
            const convs = parseGeminiConversationsFromJson(JSON.parse(txt), entry.path);
            estimatedGeminiConversations += convs.length;
            estimatedGeminiMessages += convs.reduce((s, c) => s + c.messages.length, 0);
          } catch {
            // Conta como arquivo Gemini com aviso na extração
          }
        } else if (/\.html?$/i.test(entry.path)) {
          estimatedGeminiConversations += 1;
        }
        continue;
      }

      unrecognizedFiles.push(entry.path);
    }

    const detectedPlatforms: BackupPreAnalysis['detectedPlatforms'] = [];
    if (hasGemini) detectedPlatforms.push('gemini');
    if (hasNotebookLm) detectedPlatforms.push('notebooklm');
    if (detectedPlatforms.length === 0) detectedPlatforms.push('google_takeout');

    if (unrecognizedFiles.length > 0) {
      warnings.push(
        `${unrecognizedFiles.length} arquivo(s) fora das pastas Gemini/NotebookLM não serão convertidos artificialmente em conversas e permanecerão registrados no relatório.`
      );
    }

    return {
      detectedOrigin: 'google_takeout',
      detectedPlatforms,
      compatibleForAutoImport: hasGemini || hasNotebookLm || geminiFilesCount > 0,
      estimatedCounts: {
        conversations: estimatedGeminiConversations,
        messages: estimatedGeminiMessages,
        notebooks: notebookKeys.size,
        notebookSources,
        notebookArtifacts,
        attachments,
        documents: 0,
      },
      securityIgnoredFiles,
      unrecognizedFiles,
      warnings,
    };
  },

  async extract(ctx: BackupAdapterContext): Promise<BackupExtractionResult> {
    const conversations: NormalizedConversation[] = [];
    const notebooksMap = new Map<string, NormalizedNotebook>();
    const attachments: NormalizedAttachmentRef[] = [];
    const securityIgnoredFiles: Array<{ path: string; reason: string }> = [];
    const unrecognizedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const warnings: string[] = [];
    const errors: Array<{ itemKey: string; message: string }> = [];

    const ensureNotebook = (
      key: string,
      title: string,
      entryPath: string,
      resolvedFolderPath?: string
    ): NormalizedNotebook => {
      let nb = notebooksMap.get(key);
      if (!nb) {
        const parts = entryPath.split('/');
        const nlmIdx = parts.findIndex((p) => p.toLowerCase() === 'notebooklm');
        const folderPath = resolvedFolderPath || (nlmIdx >= 0 ? parts.slice(0, nlmIdx + 2).join('/') : entryPath);
        nb = {
          externalNotebookId: makeDeterministicId('nlm_nb', key),
          sourcePlatform: 'notebooklm',
          title,
          description: `Caderno NotebookLM importado de Google Takeout (${folderPath}).`,
          folderPath,
          originType: 'extracted_from_document',
          validationStatus: 'pending',
          privacyLevel: 'private',
          sources: [],
          artifacts: [],
          createdAtIso: null,
          updatedAtIso: null,
          rawMetadata: { folderPath, zipFilename: ctx.zipFilename, zipSha256: ctx.zipSha256 },
        };
        notebooksMap.set(key, nb);
      }
      return nb;
    };

    for (const entry of ctx.entries) {
      const sec = detectSensitiveSecurityFile(entry.path);
      if (sec.blocked) {
        securityIgnoredFiles.push({
          path: entry.path,
          reason: sec.reason ?? 'Arquivo sensível bloqueado por segurança.',
        });
        continue;
      }

      if (isTakeoutArchiveMetadata(entry.path)) {
        skippedFiles.push(entry.path);
        continue;
      }

      // 1. NotebookLM (origem própria — nunca classificar como conversa!)
      const nlm = parseNotebookPath(entry.path);
      if (nlm) {
        const nb = ensureNotebook(nlm.notebookKey, nlm.notebookTitle, entry.path, nlm.folderPath);
        const mimeType = guessMimeTypeFromPath(entry.path);
        const base = getBasename(entry.path);
        const isText = isTextExtractableExtension(entry.path);
        let textContent: string | null = null;
        let limitationNote: string | null = null;

        if (isText) {
          try {
            const rawText = await readZipEntryText(ctx.source, entry, ctx.limits);
            textContent = /\.html?$/i.test(entry.path) ? stripHtmlSafely(rawText) : rawText;

            // Se for metadata.json do próprio caderno, enriquece título/descrição/datas
            if (base.toLowerCase() === 'metadata.json' || base.toLowerCase() === 'notebook.json') {
              try {
                const metaJson = JSON.parse(rawText) as Record<string, unknown>;
                if (typeof metaJson.title === 'string' && metaJson.title.trim()) {
                  nb.title = metaJson.title.trim();
                }
                if (typeof metaJson.description === 'string' && metaJson.description.trim()) {
                  nb.description = metaJson.description.trim();
                }
                nb.createdAtIso = parseTimestampFlexible(metaJson.created_at ?? metaJson.createTime) ?? nb.createdAtIso;
                nb.updatedAtIso = parseTimestampFlexible(metaJson.updated_at ?? metaJson.updateTime) ?? nb.updatedAtIso;
                nb.rawMetadata = { ...nb.rawMetadata, metadataFile: entry.path, ...metaJson };
              } catch {
                // JSON preservado mesmo se formato diferir
              }
            }
          } catch (err) {
            limitationNote = `Falha ao extrair texto de "${entry.path}": ${err instanceof Error ? err.message : String(err)}`;
            warnings.push(limitationNote);
          }
        } else {
          limitationNote = `Formato binário (${mimeType}) preservado intacto no GCS; extração textual automática não aplicada.`;
        }

        // Todos os binários ou fontes de caderno ficam registrados como anexos preserváveis no GCS
        const attRef: NormalizedAttachmentRef = {
          externalId: makeDeterministicId('nlm_att', entry.path),
          zipEntryPath: entry.path,
          filename: base,
          mimeType,
          sizeBytes: entry.uncompressedSize,
          sha256Hash: null,
          storageObjectKey: null,
          sourcePlatform: 'notebooklm',
        };
        attachments.push(attRef);

        if (isArtifactSubPath(nlm.subPath, entry.path)) {
          const artifact: NormalizedNotebookArtifact = {
            externalArtifactId: makeDeterministicId('nlm_art', nb.externalNotebookId, entry.path),
            title: base.replace(/\.[^.]+$/, '') || base,
            artifactType: base.toLowerCase().includes('audio') ? 'audio_overview' : 'generated_note',
            zipEntryPath: entry.path,
            mimeType,
            contentText: textContent,
            storageObjectKey: null,
            originType: 'ai_generated',
            validationStatus: 'pending',
            createdAtIso: nb.createdAtIso,
            rawMetadata: { subPath: nlm.subPath, limitationNote },
          };
          nb.artifacts.push(artifact);
        } else {
          const sourceItem: NormalizedNotebookSource = {
            externalSourceId: makeDeterministicId('nlm_src', nb.externalNotebookId, entry.path),
            title: base,
            sourceType: detectNotebookSourceType(entry.path),
            zipEntryPath: entry.path,
            mimeType,
            fileSizeBytes: entry.uncompressedSize,
            sha256Hash: null,
            storageObjectKey: null,
            extractedText: textContent,
            limitationNote,
            rawMetadata: { subPath: nlm.subPath },
          };
          nb.sources.push(sourceItem);
        }
        continue;
      }

      // 2. Gemini (origem própria distinta de NotebookLM)
      if (isGeminiPath(entry.path)) {
        const lower = entry.path.toLowerCase();
        if (lower.endsWith('.json')) {
          try {
            const text = await readZipEntryText(ctx.source, entry, ctx.limits);
            const parsedConvs = parseGeminiConversationsFromJson(JSON.parse(text), entry.path);
            if (parsedConvs.length > 0) {
              conversations.push(...parsedConvs);
            } else {
              unrecognizedFiles.push(entry.path);
              warnings.push(`Arquivo JSON do Gemini "${entry.path}" não possui estrutura reconhecida de conversa; preservado sem conversão artificial.`);
            }
          } catch (err) {
            errors.push({
              itemKey: entry.path,
              message: `Erro ao ler JSON Gemini "${entry.path}": ${err instanceof Error ? err.message : String(err)}`,
            });
          }
          continue;
        }

        if (lower.endsWith('.html') || lower.endsWith('.htm')) {
          try {
            const html = await readZipEntryText(ctx.source, entry, ctx.limits);
            const parsedConvs = parseGeminiConversationsFromHtml(html, entry.path);
            if (parsedConvs.length > 0) {
              conversations.push(...parsedConvs);
            } else {
              unrecognizedFiles.push(entry.path);
              warnings.push(`Arquivo HTML "${entry.path}" não corresponde a histórico reconhecido do Gemini; não convertido em conversa.`);
            }
          } catch (err) {
            errors.push({
              itemKey: entry.path,
              message: `Erro ao ler HTML Gemini "${entry.path}": ${err instanceof Error ? err.message : String(err)}`,
            });
          }
          continue;
        }

        // Anexos dentro da pasta Gemini
        attachments.push({
          externalId: makeDeterministicId('gem_att', entry.path),
          zipEntryPath: entry.path,
          filename: getBasename(entry.path),
          mimeType: guessMimeTypeFromPath(entry.path),
          sizeBytes: entry.uncompressedSize,
          sha256Hash: null,
          storageObjectKey: null,
          sourcePlatform: 'gemini',
        });
        continue;
      }

      // 3. Demais arquivos fora de Gemini/NotebookLM não são forçados em conversas
      unrecognizedFiles.push(entry.path);
    }

    if (unrecognizedFiles.length > 0) {
      warnings.push(
        `${unrecognizedFiles.length} arquivo(s) do pacote Takeout possuem formato ou pasta não reconhecida como Gemini/NotebookLM e foram preservados apenas no ZIP original.`
      );
    }

    return {
      conversations,
      notebooks: Array.from(notebooksMap.values()),
      documents: [],
      attachments,
      securityIgnoredFiles,
      unrecognizedFiles,
      skippedFiles,
      warnings,
      errors,
    };
  },
};
