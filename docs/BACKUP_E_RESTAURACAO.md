# Procedimento Real de Backup e Restauração

## Fábio Teraoka Personal Archive

Este documento descreve a diferença operacional entre **registro**, **execução efetiva** e **restauração comprovada**, além do procedimento necessário para operar backups reais do PostgreSQL (Neon) e dos arquivos originais do Google Cloud Storage (GCS).

---

## 1. Separação de Responsabilidades

1. **Registro de backup (implementado na aplicação)**  
   O endpoint `POST /api/integrations/backup/report` e as tabelas `backup_runs`, `backup_restore_tests` e `backup_alerts` **apenas registram e auditam** resultados enviados por um executor externo autenticado via `BACKUP_RUNNER_TOKEN`. A existência desse endpoint **não** significa que backups estejam sendo executados.
2. **Execução efetiva (configuração externa obrigatória)**  
   Requer um executor externo agendado (por exemplo, **Cloud Run Job + Cloud Scheduler** ou runner CI/cron seguro) que execute o dump do PostgreSQL e a sincronização dos objetos do GCS para um **destino independente** do bucket primário, calculando o `manifest_sha256`.
3. **Restauração comprovada (validação periódica obrigatória)**  
   Um backup só é considerado confiável após restauração real em **ambiente isolado** (branch temporário do Neon e diretório/bucket de validação isolado) com conferência de integridade e registro em `backup_restore_tests`.

---

## 2. Pré-requisitos de Infraestrutura

- **Destino independente (`BACKUP_DESTINATION`)**: bucket GCS exclusivo para backups em região diferente do bucket primário (`GCS_BUCKET_NAME`), ou repositório S3/GCS dedicado.
- **Versionamento e retenção**:
  - Habilitar **Object Versioning** no bucket de backup.
  - Configurar **Lifecycle / Retention Policy** compatível com `BACKUP_RETENTION_DAYS` (mínimo recomendado: `30` dias) e bloqueio contra exclusão acidental.
- **Credenciais de menor privilégio**:
  - Conta de serviço do executor externo com leitura do bucket primário (`roles/storage.objectViewer`) e escrita no bucket de backup (`roles/storage.objectCreator`).
  - String de conexão PostgreSQL somente-leitura/backup para `pg_dump`.
  - Segredo `BACKUP_RUNNER_TOKEN` compartilhado entre o executor externo e a aplicação.

---

## 3. Procedimento Real de Backup (Execução Externa)

### 3.1 PostgreSQL / Neon
```bash
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
DUMP_FILE="neon_archive_${TIMESTAMP}.dump"

pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-acl \
  --file="$DUMP_FILE"

DUMP_SHA256=$(sha256sum "$DUMP_FILE" | awk '{print $1}')
gcloud storage cp "$DUMP_FILE" "${BACKUP_DESTINATION}/postgresql/${DUMP_FILE}"
```

### 3.2 Arquivos Originais no Google Cloud Storage
```bash
gcloud storage rsync \
  "gs://${GCS_BUCKET_NAME}/originals" \
  "${BACKUP_DESTINATION}/gcs_originals/originals" \
  --recursive \
  --checksums-only
```

### 3.3 Geração do Manifesto e Reporte Autenticado
Após confirmar o envio dos artefatos ao destino independente, gerar o hash SHA-256 do manifesto consolidado e reportar ao endpoint receptor:

```bash
curl -sS -X POST "${APP_URL}/api/integrations/backup/report" \
  -H "Authorization: Bearer ${BACKUP_RUNNER_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "{
    \"kind\": \"backup_run\",
    \"backup_scope\": \"full\",
    \"trigger_type\": \"scheduled\",
    \"status\": \"verified\",
    \"destination_uri\": \"${BACKUP_DESTINATION}/postgresql/${DUMP_FILE}\",
    \"retention_days\": 30,
    \"versioning_enabled\": true,
    \"manifest_sha256\": \"${DUMP_SHA256}\",
    \"size_bytes\": $(wc -c < "$DUMP_FILE")
  }"
```

Em caso de falha em qualquer etapa do executor, reportar `"status": "failed"` com `"error_message"` para gerar automaticamente um alerta crítico em `backup_alerts`.

---

## 4. Procedimento Real de Restauração em Ambiente Isolado

**Nunca testar restauração diretamente no banco ou bucket de produção.**

### 4.1 Restauração do PostgreSQL em Branch Isolado (Neon)
1. Criar um branch/banco isolado temporário no Neon (ex.: `restore-drill-YYYYMMDD`).
2. Baixar o artefato do bucket independente e validar o hash antes de restaurar:
   ```bash
   gcloud storage cp "${BACKUP_DESTINATION}/postgresql/${DUMP_FILE}" "./${DUMP_FILE}"
   echo "${DUMP_SHA256}  ${DUMP_FILE}" | sha256sum --check
   ```
3. Restaurar no banco isolado:
   ```bash
   pg_restore \
     --dbname="$ISOLATED_RESTORE_DATABASE_URL" \
     --clean \
     --if-exists \
     --no-owner \
     "./${DUMP_FILE}"
   ```
4. Validar integridade dos dados restaurados:
   ```sql
   SELECT
     (SELECT COUNT(*) FROM sources) AS total_sources,
     (SELECT COUNT(*) FROM documents) AS total_documents,
     (SELECT COUNT(*) FROM conversations) AS total_conversations,
     (SELECT COUNT(*) FROM knowledge_notes) AS total_knowledge_notes;
   ```

### 4.2 Validação dos Originais no GCS Secundário
1. Conferir amostra de chaves `storage_object_key` listadas na tabela `sources` restaurada contra os objetos em `${BACKUP_DESTINATION}/gcs_originals/`.
2. Baixar uma amostra e comparar o hash `sha256_hash` gravado em `sources` com o conteúdo efetivamente restaurado.

### 4.3 Registro da Comprovação de Restauração
Registrar o resultado do exercício via runner ou na aba **Backup e restauração** da Administração (`POST /api/integrations/backup/report` com `"kind": "restore_test"`), informando o ambiente isolado, status (`passed`/`failed`) e se a integridade SHA-256 foi confirmada.
