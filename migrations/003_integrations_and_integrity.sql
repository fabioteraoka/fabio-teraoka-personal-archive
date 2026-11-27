-- Migration 003: Integridade de arquivos em 5 etapas, API de ingestão de IAs e estratégia real de backup
-- Compatível com PostgreSQL 15+ (Neon) - exclusivamente aditiva, sem alterações destrutivas

-- 1. Evolução da tabela sources para distinguir as 5 etapas de integridade de arquivos
ALTER TABLE sources
  ADD COLUMN IF NOT EXISTS file_received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS file_validated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS db_registered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS gcs_stored_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS content_indexed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pipeline_stage TEXT NOT NULL DEFAULT 'db_registered',
  ADD COLUMN IF NOT EXISTS storage_error TEXT;

ALTER TABLE sources DROP CONSTRAINT IF EXISTS sources_import_status_check;
ALTER TABLE sources
  ADD CONSTRAINT sources_import_status_check
  CHECK (import_status IN ('registered', 'stored', 'pending_processing', 'processed', 'failed', 'storage_failed', 'duplicate'));

ALTER TABLE sources DROP CONSTRAINT IF EXISTS sources_pipeline_stage_check;
ALTER TABLE sources
  ADD CONSTRAINT sources_pipeline_stage_check
  CHECK (pipeline_stage IN ('received', 'validated', 'db_registered', 'gcs_stored', 'extracted_indexed', 'storage_failed'));

CREATE INDEX IF NOT EXISTS idx_sources_pipeline_stage ON sources(pipeline_stage);

-- 2. Credenciais individuais e revogáveis para API de entrada de outras IAs
CREATE TABLE IF NOT EXISTS ai_integration_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  source_app TEXT NOT NULL CHECK (source_app IN ('chatgpt', 'gemini', 'grok', 'claude', 'custom')),
  key_prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['ingest:conversation']::TEXT[],
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_integration_keys_app ON ai_integration_keys(source_app);
CREATE INDEX IF NOT EXISTS idx_ai_integration_keys_active ON ai_integration_keys(revoked_at, expires_at);

-- 3. Fila de entrada (quarentena) para revisão e aprovação pelo proprietário
CREATE TABLE IF NOT EXISTS ai_ingestion_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_key_id UUID REFERENCES ai_integration_keys(id) ON DELETE SET NULL,
  source_app TEXT NOT NULL CHECK (source_app IN ('chatgpt', 'gemini', 'grok', 'claude', 'custom')),
  external_id TEXT NOT NULL,
  idempotency_key TEXT,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('conversation', 'knowledge_note', 'document')),
  title TEXT NOT NULL,
  raw_content JSONB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (review_status IN ('pending_review', 'approved', 'rejected')),
  origin_type TEXT NOT NULL DEFAULT 'ai_generated' CHECK (origin_type = 'ai_generated'),
  promoted_resource_type TEXT,
  promoted_resource_id UUID,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_ingestion_external_unique
  ON ai_ingestion_queue(source_app, external_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_ingestion_idempotency_unique
  ON ai_ingestion_queue(source_app, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_ingestion_review_status
  ON ai_ingestion_queue(review_status, created_at DESC);

-- 4. Estratégia real de Backup: execuções, testes de restauração e alertas
CREATE TABLE IF NOT EXISTS backup_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_scope TEXT NOT NULL CHECK (backup_scope IN ('postgresql', 'gcs_originals', 'full')),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual', 'external_runner')),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'verified', 'failed')),
  destination_uri TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 30,
  versioning_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  manifest_sha256 TEXT,
  size_bytes BIGINT,
  records_count INTEGER,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backup_runs_status_completed
  ON backup_runs(status, completed_at DESC);

CREATE TABLE IF NOT EXISTS backup_restore_tests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_run_id UUID REFERENCES backup_runs(id) ON DELETE SET NULL,
  isolated_environment TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed')),
  integrity_verified BOOLEAN NOT NULL DEFAULT FALSE,
  duration_ms INTEGER,
  notes TEXT,
  tested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_backup_restore_tests_tested
  ON backup_restore_tests(tested_at DESC);

CREATE TABLE IF NOT EXISTS backup_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
  alert_type TEXT NOT NULL CHECK (alert_type IN ('backup_failed', 'rpo_exceeded', 'integrity_mismatch', 'restore_test_failed')),
  message TEXT NOT NULL,
  backup_run_id UUID REFERENCES backup_runs(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backup_alerts_open
  ON backup_alerts(resolved_at, created_at DESC);
