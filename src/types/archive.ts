export type OriginType =
  | 'owner_confirmed'
  | 'extracted_from_document'
  | 'reported_in_conversation'
  | 'ai_generated'
  | 'pending_validation';

export type ValidationStatus =
  | 'pending'
  | 'validated'
  | 'needs_review'
  | 'rejected';

export type PrivacyLevel =
  | 'private'
  | 'restricted'
  | 'public_approved';

export type ProjectStatus =
  | 'planning'
  | 'active'
  | 'paused'
  | 'completed'
  | 'archived';

export type SourceKind =
  | 'chatgpt_zip'
  | 'google_takeout'
  | 'grok_export'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'txt'
  | 'markdown'
  | 'image'
  | 'manual_entry'
  | 'other';

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface SystemStatus {
  appName: string;
  environment: string;
  database: {
    provider?: 'postgresql' | 'firestore' | 'none';
    firestoreDatabaseId?: string | null;
    configured: boolean;
    connected: boolean;
    migrationsApplied: number;
    pendingMigrations: number;
    error?: string;
  };
  auth: {
    firebaseClientConfigured: boolean;
    firebaseServerConfigured: boolean;
    adminConfigured: boolean;
    devAuthBypass: boolean;
  };
  storage: {
    driver: string;
    configured: boolean;
    bucketNameConfigured: boolean;
    maxUploadSizeMb: number;
  };
}

export type DiagnosticStatus =
  | 'not_configured'
  | 'configured'
  | 'connected'
  | 'error'
  | 'not_tested';

export interface EnvVarRequirement {
  name: string;
  scope: 'server' | 'client';
  present: boolean;
  required: boolean;
}

export interface IntegrationDiagnostic {
  id: 'postgresql' | 'firestore' | 'firebase_auth' | 'gcs_storage' | 'ai_api' | 'backup';
  name: string;
  status: DiagnosticStatus;
  testedAt: string | null;
  summary: string;
  blocker: string | null;
  nextAction: string | null;
  requiredVars: EnvVarRequirement[];
  metrics: Array<{ label: string; value: string }>;
  canLiveTest: boolean;
}

export interface DiagnosticsReport {
  generatedAt: string;
  liveTested: boolean;
  integrations: IntegrationDiagnostic[];
}

export type AiSourceApp = 'chatgpt' | 'gemini' | 'grok' | 'claude' | 'custom';
export type AiIngestionScope =
  | 'ingest:conversation'
  | 'ingest:knowledge'
  | 'ingest:decision'
  | 'ingest:document'
  | 'update:records'
  | 'read:authorized';
export type AiIngestionTargetKind = 'conversation' | 'knowledge_note' | 'decision' | 'document';
export type AiReviewStatus = 'pending_review' | 'approved' | 'rejected';

export interface AiIntegrationKey {
  id: string;
  name: string;
  source_app: AiSourceApp;
  key_prefix: string;
  scopes: AiIngestionScope[];
  auto_publish?: boolean;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AiIngestionQueueItem {
  id: string;
  integration_key_id: string | null;
  source_app: AiSourceApp;
  external_id: string;
  idempotency_key: string | null;
  target_kind: AiIngestionTargetKind;
  title: string;
  raw_content: Record<string, unknown>;
  payload_sha256: string;
  captured_at: string;
  review_status: AiReviewStatus;
  origin_type: 'ai_generated';
  promoted_resource_type: string | null;
  promoted_resource_id: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  created_at: string;
}

export interface BackupRun {
  id: string;
  backup_scope: 'postgresql' | 'gcs_originals' | 'full';
  trigger_type: 'scheduled' | 'manual' | 'external_runner';
  status: 'running' | 'completed' | 'verified' | 'failed';
  destination_uri: string;
  retention_days: number;
  versioning_enabled: boolean;
  manifest_sha256: string | null;
  size_bytes: number | null;
  records_count: number | null;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
  verified_at: string | null;
  created_at: string;
}

export interface BackupRestoreTest {
  id: string;
  backup_run_id: string | null;
  isolated_environment: string;
  status: 'passed' | 'failed';
  integrity_verified: boolean;
  duration_ms: number | null;
  notes: string | null;
  tested_at: string;
}

export interface BackupAlert {
  id: string;
  severity: 'warning' | 'critical';
  alert_type: 'backup_failed' | 'rpo_exceeded' | 'integrity_mismatch' | 'restore_test_failed';
  message: string;
  backup_run_id: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface BackupOverview {
  policy: {
    enabled: boolean;
    destinationConfigured: boolean;
    retentionDays: number;
    versioningEnabled: boolean;
    maxAgeHours: number;
    runnerTokenConfigured: boolean;
    externalRunnerConfigured: boolean;
    schedulerConfigured: boolean;
  };
  lastCompletedBackup: BackupRun | null;
  lastRestoreTest: BackupRestoreTest | null;
  runs: BackupRun[];
  restoreTests: BackupRestoreTest[];
  alerts: BackupAlert[];
}

export interface AuthenticatedUser {
  id: string | null;
  firebaseUid: string;
  email: string;
  displayName: string | null;
  photoUrl: string | null;
  role: 'owner' | 'admin';
}

export interface Category {
  id: string;
  parent_id: string | null;
  code: string | null;
  name: string;
  slug: string;
  description: string | null;
  sort_order: number;
  is_archived: boolean;
  privacy_level: PrivacyLevel;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: string;
  category_id: string | null;
  category_name?: string | null;
  organization_id: string | null;
  title: string;
  description: string | null;
  status: ProjectStatus;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  started_at: string | null;
  target_date: string | null;
  created_at: string;
  updated_at: string;
}

export type FilePipelineStage =
  | 'received'
  | 'validated'
  | 'db_registered'
  | 'gcs_stored'
  | 'extracted_indexed'
  | 'storage_failed';

export interface SourceRecord {
  id: string;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  source_kind: SourceKind;
  title: string;
  description: string | null;
  original_filename: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  sha256_hash: string | null;
  storage_provider: string;
  storage_object_key: string | null;
  processed_object_key: string | null;
  import_status: string;
  pipeline_stage?: FilePipelineStage;
  file_received_at?: string | null;
  file_validated_at?: string | null;
  db_registered_at?: string | null;
  gcs_stored_at?: string | null;
  content_indexed_at?: string | null;
  storage_error?: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  created_at: string;
  updated_at: string;
}

export interface DocumentRecord {
  id: string;
  source_id: string | null;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  title: string;
  description: string | null;
  document_type: string;
  original_filename: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  sha256_hash: string | null;
  storage_object_key: string | null;
  processed_object_key: string | null;
  original_content: string | null;
  summary: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  document_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessage {
  id?: string;
  conversation_id?: string;
  sequence_order: number;
  role: MessageRole;
  author_name?: string | null;
  content: string;
  message_timestamp?: string | null;
  origin_type?: OriginType;
}

export interface Conversation {
  id: string;
  source_id: string | null;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  ai_provider: string;
  title: string;
  description: string | null;
  summary: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  conversation_started_at: string | null;
  message_count?: number;
  messages?: ConversationMessage[];
  created_at: string;
  updated_at: string;
}

export interface KnowledgeNote {
  id: string;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  source_id: string | null;
  source_title?: string | null;
  source_conversation_id: string | null;
  source_document_id: string | null;
  title: string;
  description: string | null;
  original_content: string | null;
  summary: string | null;
  interpretation: string | null;
  confirmed_fact: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  created_at: string;
  updated_at: string;
}

export interface DecisionRecord {
  id: string;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  source_id: string | null;
  title: string;
  description: string | null;
  context: string | null;
  decision_made: string;
  rationale: string | null;
  decided_at: string;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  created_at: string;
  updated_at: string;
}

export interface ShareRecord {
  id: string;
  share_token: string;
  target_type: 'knowledge_note' | 'decision' | 'project' | 'document_summary';
  target_id: string;
  public_title: string;
  public_summary: string;
  permission: 'read';
  include_original_file: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  is_listed_publicly: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  actor_email: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  summary: string;
  created_at: string;
}

export interface DashboardSummary {
  counts: {
    conversations: number;
    documents: number;
    projects: number;
    categories: number;
    knowledgeNotes: number;
    decisions: number;
    pendingValidation: number;
  };
  recentRecords: Array<{
    id: string;
    record_type: 'conversation' | 'document' | 'project' | 'knowledge_note' | 'decision';
    title: string;
    origin_type: OriginType;
    validation_status: ValidationStatus;
    category_name: string | null;
    created_at: string;
  }>;
  activeProjects: Project[];
  pendingItems: Array<{
    id: string;
    record_type: string;
    title: string;
    origin_type: OriginType;
    created_at: string;
  }>;
  recentActivity: AuditLog[];
}

export interface SearchResultItem {
  id: string;
  record_type: 'conversation' | 'document' | 'project' | 'knowledge_note' | 'decision';
  title: string;
  excerpt: string | null;
  category_id: string | null;
  category_name: string | null;
  project_id: string | null;
  project_title: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  created_at: string;
  rank?: number;
}
