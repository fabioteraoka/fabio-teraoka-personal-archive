import type { BackupPreAnalysis } from '../types.ts';
import type { BackupAdapterContext, BackupExtractionResult, BackupPlatformAdapter } from './types.ts';

export const claudeAdapter: BackupPlatformAdapter = {
  id: 'claude',
  label: 'Claude (Anthropic) — Adaptador futuro',
  readyForAutoParse: false,
  version: 'claude-future-v0',

  async analyze(_ctx: BackupAdapterContext): Promise<Partial<BackupPreAnalysis>> {
    return {
      detectedOrigin: 'claude',
      detectedPlatforms: ['claude'],
      compatibleForAutoImport: false,
      compatibilityNotes: [
        'O adaptador do Claude está estruturado para implementação futura após validação com exportações reais. O arquivo original pode ser preservado no GCS, mas não gera registros fictícios.',
      ],
      estimatedCounts: {
        conversations: 0,
        messages: 0,
        notebooks: 0,
        notebookSources: 0,
        notebookArtifacts: 0,
        attachments: 0,
        documents: 0,
      },
      warnings: [
        'Exportação identificada como Claude (adaptador futuro): conversão automática ainda não habilitada.',
      ],
    };
  },

  async extract(ctx: BackupAdapterContext): Promise<BackupExtractionResult> {
    return {
      conversations: [],
      notebooks: [],
      documents: [],
      attachments: [],
      securityIgnoredFiles: [],
      unrecognizedFiles: ctx.entries.map((e) => e.path),
      skippedFiles: [],
      warnings: [
        'Adaptador Claude ainda não habilitado para conversão automática. O ZIP original é preservado intacto sem gerar registros artificiais.',
      ],
      errors: [],
    };
  },
};
