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

export interface BackupAttachmentRef {
  external_id: string;
  zip_entry_path: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number | null;
  sha256_hash: string | null;
  storage_object_key: string | null;
  source_platform?: string;
}

export interface DocumentRecord {
  id: string;
  source_id: string | null;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  source_platform?: string | null;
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
  is_chunked?: boolean;
  chunk_count?: number;
  limitation_note?: string | null;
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
  external_message_id?: string | null;
  parent_message_id?: string | null;
  children_ids?: string[];
  branch_id?: string | null;
  sibling_index?: number;
  is_active_branch?: boolean;
  sequence_order: number;
  role: MessageRole;
  raw_sender?: string | null;
  author_name?: string | null;
  model_name?: string | null;
  content: string;
  is_chunked?: boolean;
  chunk_count?: number;
  message_timestamp?: string | null;
  origin_type?: OriginType;
  attachments?: BackupAttachmentRef[];
}

export interface Conversation {
  id: string;
  source_id: string | null;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  ai_provider: string;
  external_conversation_id?: string | null;
  current_node_id?: string | null;
  model_name?: string | null;
  zip_sha256?: string | null;
  zip_filename?: string | null;
  source_file?: string | null;
  title: string;
  description: string | null;
  summary: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  conversation_started_at: string | null;
  conversation_updated_at?: string | null;
  message_count?: number;
  attachments?: BackupAttachmentRef[];
  messages?: ConversationMessage[];
  created_at: string;
  updated_at: string;
}

export interface NotebookSourceRecord {
  id: string;
  notebook_id: string;
  external_source_id: string;
  title: string;
  source_type: string;
  zip_entry_path: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  sha256_hash: string | null;
  storage_object_key: string | null;
  extracted_text: string | null;
  is_chunked: boolean;
  chunk_count: number;
  limitation_note: string | null;
  created_at: string;
}

export interface NotebookArtifactRecord {
  id: string;
  notebook_id: string;
  external_artifact_id: string;
  title: string;
  artifact_type: string;
  zip_entry_path: string | null;
  mime_type: string | null;
  content_text: string | null;
  storage_object_key: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  created_at_iso: string | null;
  created_at: string;
}

export interface NotebookRecord {
  id: string;
  batch_id: string | null;
  category_id: string | null;
  category_name?: string | null;
  project_id: string | null;
  project_title?: string | null;
  external_notebook_id: string;
  source_platform: 'notebooklm';
  title: string;
  description: string | null;
  folder_path: string;
  zip_sha256: string | null;
  origin_type: OriginType;
  validation_status: ValidationStatus;
  privacy_level: PrivacyLevel;
  source_count: number;
  artifact_count: number;
  sources?: NotebookSourceRecord[];
  artifacts?: NotebookArtifactRecord[];
  created_at: string;
  updated_at: string;
}

export interface BackupImportBatchRecord {
  id: string;
  zip_filename: string;
  zip_size_bytes: number;
  zip_sha256: string;
  detected_origin: string;
  selected_origin: string;
  detected_platforms: string[];
  adapter_version: string | null;
  status: string;
  category_id: string | null;
  project_id: string | null;
  storage_provider: 'gcs' | 'unconfigured';
  storage_object_key: string | null;
  gcs_verified_at: string | null;
  upload_session_id: string | null;
  upload_committed_bytes: number;
  total_items_planned: number;
  completed_items_count: number;
  completed_external_keys: string[];
  counts: {
    analyzedEntries: number;
    conversationsImported: number;
    messagesImported: number;
    notebooksImported: number;
    notebookSourcesImported: number;
    notebookArtifactsImported: number;
    documentsImported: number;
    attachmentsPreserved: number;
    skippedCount: number;
    securityIgnoredCount: number;
    duplicateCount: number;
    failedCount: number;
  };
  security_ignored_files: Array<{ path: string; reason: string }>;
  unrecognized_files: string[];
  warnings: string[];
  errors: Array<{ itemKey: string; message: string }>;
  started_at: string;
  finished_at: string | null;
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
    notebooks?: number;
    pendingValidation: number;
  };
  recentRecords: Array<{
    id: string;
    record_type: 'conversation' | 'document' | 'project' | 'knowledge_note' | 'decision' | 'notebook';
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
  record_type: 'conversation' | 'document' | 'project' | 'knowledge_note' | 'decision' | 'notebook';
  ai_provider?: string | null;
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
