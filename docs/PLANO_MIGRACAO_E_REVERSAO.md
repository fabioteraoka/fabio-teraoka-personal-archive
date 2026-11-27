# Plano de Migração e Reversão (Neon PostgreSQL -> Google Cloud SQL)

Este documento descreve o procedimento seguro de migração paralela do **Fábio Teraoka Personal Archive** para o Google Cloud SQL (`southamerica-east1`), mantendo o banco **Neon PostgreSQL** atual íntegro e operacional como fallback imediato durante toda a validação.

> **Regra obrigatória:** Nunca apagar, truncar ou sobrescrever o banco Neon ou arquivos existentes antes da validação completa em produção e confirmação explícita do proprietário.

---

## 1. Arquitetura preservada

- O schema relacional (`migrations/001_initial_schema.sql`, `002_archive_knowledge_graph.sql`, `003_integrations_ingestion_backup.sql`) é integralmente preservado com UUIDs, transações ACID e Full-Text Search (`tsvector` + GIN).
- A aplicação suporta conexão simultânea por:
  - `DATABASE_URL` (Neon com TLS ou Cloud SQL via URI com `?host=/cloudsql/...`), ou
  - `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD` e `SQL_DB_NAME` (Cloud SQL Auth Proxy via socket Unix no Cloud Run).

---

## 2. Pré-requisitos antes da migração

1. Projeto GCP `fabio-teraoka-personal-archive` criado e com conta de faturamento vinculada (mediante autorização prévia).
2. Instância Cloud SQL PostgreSQL provisionada em `southamerica-east1` com banco de dados dedicado (ex.: `personal_archive`) e usuário de aplicação com menor privilégio.
3. Buckets privados no Google Cloud Storage (`primary` e `backup/DR` independente) com versionamento habilitado.
4. Firebase Authentication configurado com provedor Google e `APP_URL` autorizada em **Authorized domains**.
5. Segredos gravados no Secret Manager (`SQL_PASSWORD`, `BACKUP_RUNNER_TOKEN`, `GEMINI_API_KEY`, etc.) e concedidos à Service Account dedicada do Cloud Run (`roles/cloudsql.client`, `roles/secretmanager.secretAccessor`, `roles/storage.objectUser` no bucket primário).

---

## 3. Etapas da migração controlada (sem perda de dados)

1. **Congelamento breve de escrita (opcional na virada final):** pausar ingestões externas no Neon para evitar divergência entre snapshot e leitura.
2. **Exportação lógica do Neon:**
   ```bash
   pg_dump "$NEON_DATABASE_URL" --format=custom --no-owner --no-privileges --file=neon_archive.dump
   ```
3. **Aplicação do schema ou restauração no Cloud SQL (via Cloud SQL Auth Proxy):**
   - Para base vazia: executar `migrations/001`, `002` e `003` (ou `POST /api/admin/diagnostics/migrate`).
   - Para base com registros existentes no Neon: restaurar com:
     ```bash
     pg_restore --no-owner --no-privileges --dbname="$CLOUD_SQL_ADMIN_URL" neon_archive.dump
     ```
4. **Conferência de integridade pós-carga:**
   - Validar contagem de registros nas tabelas `users`, `sources`, `documents`, `conversations`, `knowledge_notes`, `projects`, `ai_ingestion_queue`, `backup_runs` e `schema_migrations`.
   - Conferir existência e sincronização dos registros em `schema_migrations` (`001`, `002`, `003`).
5. **Validação paralela no Cloud Run:**
   - Implantar revisão apontando para Cloud SQL (`SQL_HOST=/cloudsql/PROJECT:REGION:INSTANCE`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`) e executar testes reais na aba **Administração**:
     - Diagnóstico PostgreSQL (conexão + migrations aplicadas);
     - Login real Google via Firebase Auth + sincronização `users.id`;
     - Upload/leitura/remoção no bucket GCS primário;
     - Ingestão externa com chave `ftia_` em quarentena e aprovação manual;
     - Execução real de backup e teste de restauração isolado.

---

## 4. Plano de reversão imediata (Rollback)

Caso qualquer validação falhe após a virada para o Cloud SQL:

1. **Nenhuma operação destrutiva terá sido feita no Neon** — o banco original permanece íntegro.
2. Atualizar a revisão do Cloud Run (ou Secret Manager) removendo `SQL_HOST`/`SQL_USER`/`SQL_PASSWORD`/`SQL_DB_NAME` e restaurando `DATABASE_URL` apontando para a string SSL do Neon.
3. Redirecionar tráfego imediatamente para a revisão anterior estável do Cloud Run (`gcloud run services update-traffic ... --to-revisions=<revisao-anterior>=100`).
4. Registrar eventuais novos objetos gravados no período de teste antes de descartar a instância temporária, se aplicável.
