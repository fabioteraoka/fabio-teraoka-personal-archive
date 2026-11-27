-- Migration 001: Estrutura inicial do Fábio Teraoka Personal Archive
-- Compatível com PostgreSQL 15+ (Neon)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Usuários autorizados
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT,
  photo_url TEXT,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Categorias (com suporte a subcategorias e arquivamento)
CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  code TEXT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
CREATE INDEX IF NOT EXISTS idx_categories_sort ON categories(sort_order, name);

-- 3. Organizações
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  sector TEXT,
  description TEXT,
  website TEXT,
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Entidades (pessoas, sistemas, aeronaves, equipamentos, fornecedores, etc.)
CREATE TABLE IF NOT EXISTS entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  entity_type TEXT NOT NULL DEFAULT 'general',
  name TEXT NOT NULL,
  description TEXT,
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_entities_org ON entities(organization_id);

-- 5. Projetos
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planning', 'active', 'paused', 'completed', 'archived')),
  origin_type TEXT NOT NULL DEFAULT 'owner_confirmed' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'validated' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  started_at DATE,
  target_date DATE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_projects_category ON projects(category_id);

-- 6. Fontes e lotes de importação (sources)
CREATE TABLE IF NOT EXISTS sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN (
    'chatgpt_zip', 'google_takeout', 'grok_export', 'pdf', 'docx', 'xlsx', 'txt', 'markdown', 'image', 'manual_entry', 'other'
  )),
  title TEXT NOT NULL,
  description TEXT,
  original_filename TEXT,
  mime_type TEXT,
  file_size_bytes BIGINT,
  sha256_hash TEXT,
  storage_provider TEXT NOT NULL DEFAULT 'unconfigured',
  storage_object_key TEXT,
  processed_object_key TEXT,
  import_status TEXT NOT NULL DEFAULT 'registered' CHECK (import_status IN ('registered', 'stored', 'pending_processing', 'processed', 'failed', 'duplicate')),
  origin_type TEXT NOT NULL DEFAULT 'extracted_from_document' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_sha256_unique ON sources(sha256_hash) WHERE sha256_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sources_kind ON sources(source_kind);
CREATE INDEX IF NOT EXISTS idx_sources_created ON sources(created_at DESC);

-- 7. Documentos
CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  source_id UUID REFERENCES sources(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  document_type TEXT NOT NULL DEFAULT 'general',
  original_filename TEXT,
  mime_type TEXT,
  file_size_bytes BIGINT,
  sha256_hash TEXT,
  storage_object_key TEXT,
  processed_object_key TEXT,
  original_content TEXT,
  summary TEXT,
  origin_type TEXT NOT NULL DEFAULT 'extracted_from_document' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  document_date DATE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_category ON documents(category_id);
CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id);
CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256_hash);
CREATE INDEX IF NOT EXISTS idx_documents_search ON documents USING GIN (
  to_tsvector('portuguese', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(original_content, ''))
);

-- 8. Conversas de IA
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  source_id UUID REFERENCES sources(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  external_conversation_id TEXT,
  ai_provider TEXT NOT NULL DEFAULT 'chatgpt',
  title TEXT NOT NULL,
  description TEXT,
  summary TEXT,
  origin_type TEXT NOT NULL DEFAULT 'reported_in_conversation' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  conversation_started_at TIMESTAMPTZ,
  conversation_ended_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_external_unique ON conversations(ai_provider, external_conversation_id)
  WHERE external_conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_category ON conversations(category_id);
CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id);
CREATE INDEX IF NOT EXISTS idx_conversations_search ON conversations USING GIN (
  to_tsvector('portuguese', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || coalesce(summary, ''))
);

-- Relação N:N entre conversas e categorias/projetos (uma conversa pode estar ligada a vários projetos e categorias)
CREATE TABLE IF NOT EXISTS conversation_categories (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, category_id)
);

CREATE TABLE IF NOT EXISTS conversation_projects (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, project_id)
);

-- 9. Mensagens das conversas (preservando ordem, papel e timestamp)
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sequence_order INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  author_name TEXT,
  content TEXT NOT NULL,
  message_timestamp TIMESTAMPTZ,
  origin_type TEXT NOT NULL DEFAULT 'reported_in_conversation' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (conversation_id, sequence_order)
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_order ON messages(conversation_id, sequence_order);
CREATE INDEX IF NOT EXISTS idx_messages_search ON messages USING GIN (to_tsvector('portuguese', coalesce(content, '')));

-- 10. Tags e relação conversation_tags
CREATE TABLE IF NOT EXISTS tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT UNIQUE NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS conversation_tags (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, tag_id)
);

-- 11. Conhecimentos (knowledge_notes) - separando conteúdo original, resumo, interpretação e informação confirmada
CREATE TABLE IF NOT EXISTS knowledge_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  source_id UUID REFERENCES sources(id) ON DELETE SET NULL,
  source_conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  source_document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  original_content TEXT,
  summary TEXT,
  interpretation TEXT,
  confirmed_fact TEXT,
  origin_type TEXT NOT NULL DEFAULT 'pending_validation' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_category ON knowledge_notes(category_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_validation ON knowledge_notes(validation_status);
CREATE INDEX IF NOT EXISTS idx_knowledge_search ON knowledge_notes USING GIN (
  to_tsvector('portuguese',
    coalesce(title, '') || ' ' || coalesce(description, '') || ' ' ||
    coalesce(original_content, '') || ' ' || coalesce(summary, '') || ' ' ||
    coalesce(interpretation, '') || ' ' || coalesce(confirmed_fact, '')
  )
);

-- 12. Decisões (decisions)
CREATE TABLE IF NOT EXISTS decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  source_id UUID REFERENCES sources(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  context TEXT,
  decision_made TEXT NOT NULL,
  rationale TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  origin_type TEXT NOT NULL DEFAULT 'owner_confirmed' CHECK (origin_type IN ('owner_confirmed', 'extracted_from_document', 'reported_in_conversation', 'ai_generated', 'pending_validation')),
  validation_status TEXT NOT NULL DEFAULT 'validated' CHECK (validation_status IN ('pending', 'validated', 'needs_review', 'rejected')),
  privacy_level TEXT NOT NULL DEFAULT 'private' CHECK (privacy_level IN ('private', 'restricted', 'public_approved')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id);
CREATE INDEX IF NOT EXISTS idx_decisions_search ON decisions USING GIN (
  to_tsvector('portuguese', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || coalesce(decision_made, '') || ' ' || coalesce(rationale, ''))
);

-- 13. Relacionamentos genéricos entre registros (grafo de conhecimento)
CREATE TABLE IF NOT EXISTS relationships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_entity_type TEXT NOT NULL,
  source_entity_id UUID NOT NULL,
  target_entity_type TEXT NOT NULL,
  target_entity_id UUID NOT NULL,
  relationship_type TEXT NOT NULL DEFAULT 'related_to',
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_entity_type, source_entity_id, target_entity_type, target_entity_id, relationship_type)
);

CREATE INDEX IF NOT EXISTS idx_relationships_source ON relationships(source_entity_type, source_entity_id);
CREATE INDEX IF NOT EXISTS idx_relationships_target ON relationships(target_entity_type, target_entity_id);

-- 14. Compartilhamentos seletivos (shares)
CREATE TABLE IF NOT EXISTS shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  share_token TEXT UNIQUE NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('knowledge_note', 'decision', 'project', 'document_summary')),
  target_id UUID NOT NULL,
  public_title TEXT NOT NULL,
  public_summary TEXT NOT NULL,
  permission TEXT NOT NULL DEFAULT 'read' CHECK (permission IN ('read')),
  include_original_file BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  is_listed_publicly BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shares_token ON shares(share_token);
CREATE INDEX IF NOT EXISTS idx_shares_public ON shares(is_listed_publicly, revoked_at, expires_at);

-- 15. Logs de auditoria (audit_logs)
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id UUID,
  summary TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON audit_logs(resource_type, resource_id);
