import type {
  OriginType,
  PrivacyLevel,
  ProjectStatus,
  SourceKind,
  ValidationStatus,
} from '../types/archive';

export const ORIGIN_LABELS: Record<OriginType, string> = {
  owner_confirmed: 'Confirmado pelo proprietário',
  extracted_from_document: 'Extraído de documento',
  reported_in_conversation: 'Relatado em conversa',
  ai_generated: 'Produzido por IA',
  pending_validation: 'Pendente de validação',
};

export const VALIDATION_LABELS: Record<ValidationStatus, string> = {
  pending: 'Pendente de validação',
  validated: 'Validado',
  needs_review: 'Em revisão',
  rejected: 'Descartado',
};

export const PRIVACY_LABELS: Record<PrivacyLevel, string> = {
  private: 'Privado',
  restricted: 'Restrito',
  public_approved: 'Aprovado para área pública',
};

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planejamento',
  active: 'Em andamento',
  paused: 'Pausado',
  completed: 'Concluído',
  archived: 'Arquivado',
};

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  chatgpt_zip: 'ZIP do ChatGPT',
  google_takeout: 'Google Takeout',
  grok_export: 'Exportação do Grok',
  pdf: 'Documento PDF',
  docx: 'Documento DOCX',
  xlsx: 'Planilha XLSX',
  txt: 'Texto TXT',
  markdown: 'Markdown',
  image: 'Imagem',
  manual_entry: 'Registro manual',
  other: 'Outro formato',
};

export const RECORD_TYPE_LABELS: Record<string, string> = {
  conversation: 'Conversa de IA',
  document: 'Documento',
  project: 'Projeto',
  knowledge_note: 'Conhecimento',
  decision: 'Decisão',
  notebook: 'Caderno NotebookLM',
};

export const AI_PLATFORM_LABELS: Record<string, string> = {
  chatgpt: 'ChatGPT',
  grok: 'Grok',
  gemini: 'Gemini',
  notebooklm: 'NotebookLM',
  google_takeout: 'Google Takeout',
  claude: 'Claude (futuro)',
  custom: 'Integração personalizada',
};

export const BACKUP_BATCH_STATUS_LABELS: Record<string, string> = {
  analyzing: 'Analisando ZIP',
  ready_to_confirm: 'Pronto para confirmação',
  uploading: 'Enviando ao GCS privado',
  awaiting_gcs_verification: 'Verificando integridade no GCS',
  processing: 'Importando em lotes',
  paused: 'Pausado (retomável)',
  completed: 'Concluído',
  completed_with_warnings: 'Concluído com avisos',
  blocked_gcs_unconfigured: 'Bloqueado: GCS não configurado',
  failed: 'Falhou',
};

export function formatDateBR(dateValue: string | null | undefined): string {
  if (!dateValue) return '—';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function formatDateTimeBR(dateValue: string | null | undefined): string {
  if (!dateValue) return '—';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
}

export function getGreetingPT(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bom dia';
  if (hour < 18) return 'Boa tarde';
  return 'Boa noite';
}
