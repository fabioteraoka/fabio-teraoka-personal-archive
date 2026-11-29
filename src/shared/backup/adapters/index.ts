import { readZipCentralDirectory, readZipEntryPrefixText, readZipEntryText, type RandomAccessSource } from '../zipReader.ts';
import {
  DEFAULT_BACKUP_ZIP_LIMITS,
  type BackupOriginSelection,
  type BackupPreAnalysis,
  type BackupZipLimits,
  type ZipEntryMeta,
} from '../types.ts';
import { chatgptAdapter } from './chatgptAdapter.ts';
import { claudeAdapter } from './claudeAdapter.ts';
import { grokAdapter } from './grokAdapter.ts';
import { takeoutAdapter } from './takeoutAdapter.ts';
import type { BackupAdapterContext, BackupExtractionResult, BackupPlatformAdapter } from './types.ts';

export const BACKUP_ADAPTERS: Record<'chatgpt' | 'grok' | 'google_takeout' | 'claude', BackupPlatformAdapter> = {
  chatgpt: chatgptAdapter,
  grok: grokAdapter,
  google_takeout: takeoutAdapter,
  claude: claudeAdapter,
};

function baseNameLower(p: string): string {
  const idx = p.lastIndexOf('/');
  return (idx >= 0 ? p.slice(idx + 1) : p).toLowerCase();
}

export async function detectBackupOriginFromZip(
  source: RandomAccessSource,
  entries: ZipEntryMeta[],
  limits: BackupZipLimits = DEFAULT_BACKUP_ZIP_LIMITS
): Promise<{
  origin: BackupPreAnalysis['detectedOrigin'];
  confidence: BackupPreAnalysis['confidence'];
  reasons: string[];
}> {
  const reasons: string[] = [];
  const bases = new Set(entries.map((e) => baseNameLower(e.path)));

  // 1. Grok
  const hasGrokBackend = entries.some(
    (e) => baseNameLower(e.path) === 'prod-grok-backend.json' || /^grok-backend.*\.json$/.test(baseNameLower(e.path))
  );
  if (hasGrokBackend) {
    reasons.push('Detectado arquivo característico do Grok (prod-grok-backend.json).');
    return { origin: 'grok', confidence: 'high', reasons };
  }

  // 2. Google Takeout (Gemini e/ou NotebookLM)
  const hasTakeoutPaths = entries.some((e) => {
    const lower = e.path.toLowerCase();
    return (
      /(^|\/)(notebooklm|gemini|gemini apps|apps do gemini|bard)(\/|$)/i.test(lower) ||
      lower.includes('minha atividade/gemini') ||
      lower.includes('minha atividade/apps do gemini') ||
      lower.includes('my activity/gemini') ||
      lower.includes('apps do gemini') ||
      lower.startsWith('takeout/')
    );
  });
  if (hasTakeoutPaths || bases.has('archive_browser.html')) {
    reasons.push('Detectada estrutura de diretórios do Google Takeout (Gemini / NotebookLM).');
    return { origin: 'google_takeout', confidence: 'high', reasons };
  }

  // 3. ChatGPT vs Claude (ambos podem conter conversations.json)
  const hasChatGptShards = entries.some((e) => /^conversations-\d+\.json$/.test(baseNameLower(e.path)));
  const hasChatGptMarkers =
    bases.has('conversation_asset_file_names.json') ||
    bases.has('conversation_summaries.json') ||
    bases.has('library_files.json') ||
    bases.has('shared_conversations.json') ||
    bases.has('export_manifest.json') ||
    bases.has('message_feedback.json') ||
    bases.has('chat.html') ||
    bases.has('user.json') ||
    bases.has('model_comparisons.json');

  if (hasChatGptShards || hasChatGptMarkers) {
    reasons.push('Detectados manifestos característicos da exportação ChatGPT (conversations-*.json / mapping / chat.html).');
    return { origin: 'chatgpt', confidence: 'high', reasons };
  }

  const convEntry = entries.find((e) => baseNameLower(e.path) === 'conversations.json');
  if (convEntry) {
    if (convEntry.uncompressedSize <= 25 * 1024 * 1024) {
      try {
        const sampleText = await readZipEntryText(source, convEntry, limits);
        const parsed = JSON.parse(sampleText) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
          const first = parsed[0] as Record<string, unknown>;
          if ('mapping' in first || 'current_node' in first) {
            reasons.push('Detectado "conversations.json" com árvore "mapping" / "current_node" do ChatGPT.');
            return { origin: 'chatgpt', confidence: 'high', reasons };
          }
          if ('chat_messages' in first && 'uuid' in first) {
            reasons.push('Detectado "conversations.json" com estrutura "uuid" + "chat_messages" compatível com Claude.');
            return { origin: 'claude', confidence: 'high', reasons };
          }
        }
      } catch {
        // Fallback para inspeção por prefixo abaixo
      }
    }
    try {
      const prefix = await readZipEntryPrefixText(source, convEntry, 65536, limits);
      if (/"mapping"\s*:/.test(prefix) && (/"current_node"\s*:/.test(prefix) || /"create_time"\s*:/.test(prefix))) {
        reasons.push('Detectado prefixo de "conversations.json" (>25 MB) com árvore "mapping" do ChatGPT.');
        return { origin: 'chatgpt', confidence: 'high', reasons };
      }
      if (/"chat_messages"\s*:/.test(prefix) && /"uuid"\s*:/.test(prefix)) {
        reasons.push('Detectado prefixo de "conversations.json" com estrutura compatível com Claude.');
        return { origin: 'claude', confidence: 'high', reasons };
      }
    } catch {
      // Fallback para inconclusivo caso leitura por prefixo falhe
    }
  }

  reasons.push('Estrutura do ZIP não correspondeu com certeza automática a ChatGPT, Grok ou Google Takeout.');
  return { origin: 'inconclusive', confidence: 'low', reasons };
}

export async function analyzeBackupPackage(params: {
  source: RandomAccessSource;
  zipFilename: string;
  zipSha256: string;
  selectedOrigin?: BackupOriginSelection;
  limits?: BackupZipLimits;
}): Promise<{
  preAnalysis: BackupPreAnalysis;
  context: BackupAdapterContext;
}> {
  const limits = params.limits ?? DEFAULT_BACKUP_ZIP_LIMITS;
  const dir = await readZipCentralDirectory(params.source, limits);

  const context: BackupAdapterContext = {
    source: params.source,
    entries: dir.entries,
    entryByPath: dir.entryByPath,
    limits,
    zipFilename: params.zipFilename,
    zipSha256: params.zipSha256,
    zipSizeBytes: params.source.size,
  };

  const detected = await detectBackupOriginFromZip(params.source, dir.entries, limits);
  const effectiveOrigin =
    params.selectedOrigin && params.selectedOrigin !== 'auto'
      ? params.selectedOrigin
      : detected.origin;

  const baseAnalysis: BackupPreAnalysis = {
    zipFilename: params.zipFilename,
    zipSizeBytes: params.source.size,
    zipSha256: params.zipSha256,
    totalEntries: dir.entries.length,
    totalUncompressedBytes: dir.totalUncompressedBytes,
    detectedOrigin: effectiveOrigin,
    detectedPlatforms: effectiveOrigin === 'inconclusive' ? ['unknown'] : [effectiveOrigin],
    confidence: params.selectedOrigin && params.selectedOrigin !== 'auto' ? 'high' : detected.confidence,
    detectionReasons: detected.reasons,
    compatibleForAutoImport: false,
    compatibilityNotes: [],
    estimatedCounts: {
      conversations: 0,
      messages: 0,
      notebooks: 0,
      notebookSources: 0,
      notebookArtifacts: 0,
      attachments: 0,
      documents: 0,
    },
    securityIgnoredFiles: [],
    unrecognizedFiles: [],
    warnings: [],
  };

  if (effectiveOrigin === 'inconclusive') {
    baseAnalysis.warnings.push(
      'Origem inconclusiva pela inspeção automática. Selecione manualmente a plataforma de origem antes de confirmar.'
    );
    return { preAnalysis: baseAnalysis, context };
  }

  const adapter = BACKUP_ADAPTERS[effectiveOrigin];
  const partial = await adapter.analyze(context);

  return {
    context,
    preAnalysis: {
      ...baseAnalysis,
      ...partial,
      detectedOrigin: effectiveOrigin,
      estimatedCounts: {
        ...baseAnalysis.estimatedCounts,
        ...(partial.estimatedCounts ?? {}),
      },
      securityIgnoredFiles: partial.securityIgnoredFiles ?? [],
      unrecognizedFiles: partial.unrecognizedFiles ?? [],
      warnings: [...baseAnalysis.warnings, ...(partial.warnings ?? [])],
      compatibilityNotes: partial.compatibilityNotes ?? [],
    },
  };
}

export async function extractBackupWithAdapter(params: {
  context: BackupAdapterContext;
  origin: 'chatgpt' | 'grok' | 'google_takeout' | 'claude';
}): Promise<{ adapterVersion: string; result: BackupExtractionResult }> {
  const adapter = BACKUP_ADAPTERS[params.origin];
  const result = await adapter.extract(params.context);
  return {
    adapterVersion: adapter.version,
    result,
  };
}
