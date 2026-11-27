#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Provisionamento automatizado idempotente — Fábio Teraoka Personal Archive
# Alvo: Google Cloud (Cloud SQL PostgreSQL, GCS privado + DR, Secret Manager,
#       Service Account ADC sem chave JSON, Cloud Run e Cloud Scheduler).
#
# Pré-requisitos:
#   1. Executar em ambiente com `gcloud` autenticado (`gcloud auth login`).
#   2. Informar BILLING_ACCOUNT_ID e confirmar explicitamente criação de recursos
#      faturáveis via `CONFIRM_BILLING=true`.
# ==============================================================================

PROJECT_ID="${PROJECT_ID:-fabio-teraoka-personal-archive}"
PROJECT_NAME="${PROJECT_NAME:-Fábio Teraoka Personal Archive}"
REGION="${REGION:-southamerica-east1}"
SERVICE_NAME="${SERVICE_NAME:-fabio-teraoka-archive}"
SQL_INSTANCE="${SQL_INSTANCE:-archive-pg}"
SQL_TIER="${SQL_TIER:-db-f1-micro}"
SQL_DB_NAME="${SQL_DB_NAME:-personal_archive}"
SQL_USER="${SQL_USER:-archive_app}"
ADMIN_EMAIL="${ADMIN_EMAIL:-fteraoka@gmail.com}"
PRIMARY_BUCKET="${PRIMARY_BUCKET:-${PROJECT_ID}-files}"
BACKUP_BUCKET="${BACKUP_BUCKET:-${PROJECT_ID}-dr-backups}"
SERVICE_ACCOUNT_NAME="${SERVICE_ACCOUNT_NAME:-archive-runner}"
SERVICE_ACCOUNT_EMAIL="${SERVICE_ACCOUNT_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

if [[ -z "${BILLING_ACCOUNT_ID:-}" ]]; then
  echo "ERRO: defina BILLING_ACCOUNT_ID antes de executar (ex.: gcloud billing accounts list)."
  exit 1
fi

if [[ "${CONFIRM_BILLING:-false}" != "true" ]]; then
  echo "AVISO: este script cria recursos com cobrança contínua (Cloud SQL ${SQL_TIER} em ${REGION} e GCS)."
  echo "Para autorizar a execução, rode novamente com CONFIRM_BILLING=true."
  exit 1
fi

echo "[1/9] Verificando projeto GCP ${PROJECT_ID}..."
if ! gcloud projects describe "${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud projects create "${PROJECT_ID}" --name="${PROJECT_NAME}"
fi
gcloud config set project "${PROJECT_ID}"
gcloud billing projects link "${PROJECT_ID}" --billing-account="${BILLING_ACCOUNT_ID}"

echo "[2/9] Ativando APIs necessárias..."
gcloud services enable \
  sqladmin.googleapis.com \
  run.googleapis.com \
  secretmanager.googleapis.com \
  storage.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  cloudscheduler.googleapis.com \
  firebase.googleapis.com \
  identitytoolkit.googleapis.com

echo "[3/9] Criando Service Account de menor privilégio (ADC sem chave JSON)..."
if ! gcloud iam service-accounts describe "${SERVICE_ACCOUNT_EMAIL}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SERVICE_ACCOUNT_NAME}" \
    --display-name="Archive Cloud Run Runner"
fi

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role="roles/cloudsql.client" >/dev/null

echo "[4/9] Criando buckets privados no GCS (primário + DR independente)..."
for BUCKET in "${PRIMARY_BUCKET}" "${BACKUP_BUCKET}"; do
  if ! gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
    gcloud storage buckets create "gs://${BUCKET}" \
      --location="${REGION}" \
      --uniform-bucket-level-access \
      --public-access-prevention
  fi
  gcloud storage buckets update "gs://${BUCKET}" --versioning
done

gcloud storage buckets add-iam-policy-binding "gs://${PRIMARY_BUCKET}" \
  --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role="roles/storage.objectUser" >/dev/null

gcloud storage buckets add-iam-policy-binding "gs://${BACKUP_BUCKET}" \
  --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
  --role="roles/storage.objectAdmin" >/dev/null

echo "[5/9] Provisionando Cloud SQL PostgreSQL (${SQL_TIER} em ${REGION})..."
if ! gcloud sql instances describe "${SQL_INSTANCE}" >/dev/null 2>&1; then
  gcloud sql instances create "${SQL_INSTANCE}" \
    --database-version=POSTGRES_16 \
    --tier="${SQL_TIER}" \
    --region="${REGION}" \
    --storage-size=10 \
    --storage-type=SSD \
    --backup-start-time=03:00
fi

if ! gcloud sql databases describe "${SQL_DB_NAME}" --instance="${SQL_INSTANCE}" >/dev/null 2>&1; then
  gcloud sql databases create "${SQL_DB_NAME}" --instance="${SQL_INSTANCE}"
fi

SQL_PASSWORD="$(openssl rand -hex 24)"
BACKUP_RUNNER_TOKEN="$(openssl rand -hex 32)"

if gcloud sql users list --instance="${SQL_INSTANCE}" --format="value(name)" | grep -qx "${SQL_USER}"; then
  gcloud sql users set-password "${SQL_USER}" --instance="${SQL_INSTANCE}" --password="${SQL_PASSWORD}"
else
  gcloud sql users create "${SQL_USER}" --instance="${SQL_INSTANCE}" --password="${SQL_PASSWORD}"
fi

echo "[6/9] Gravando segredos no Secret Manager..."
upsert_secret() {
  local NAME="$1"
  local VALUE="$2"
  if ! gcloud secrets describe "${NAME}" >/dev/null 2>&1; then
    gcloud secrets create "${NAME}" --replication-policy="automatic"
  fi
  printf '%s' "${VALUE}" | gcloud secrets versions add "${NAME}" --data-file=- >/dev/null
  gcloud secrets add-iam-policy-binding "${NAME}" \
    --member="serviceAccount:${SERVICE_ACCOUNT_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" >/dev/null
}

upsert_secret "ARCHIVE_SQL_PASSWORD" "${SQL_PASSWORD}"
upsert_secret "ARCHIVE_BACKUP_RUNNER_TOKEN" "${BACKUP_RUNNER_TOKEN}"

INSTANCE_CONNECTION_NAME="$(gcloud sql instances describe "${SQL_INSTANCE}" --format='value(connectionName)')"

echo "[7/9] Build e implantação no Cloud Run..."
gcloud builds submit --tag "${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy/${SERVICE_NAME}:latest" .

gcloud run deploy "${SERVICE_NAME}" \
  --image="${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy/${SERVICE_NAME}:latest" \
  --region="${REGION}" \
  --service-account="${SERVICE_ACCOUNT_EMAIL}" \
  --add-cloudsql-instances="${INSTANCE_CONNECTION_NAME}" \
  --allow-unauthenticated \
  --min-instances=0 \
  --max-instances=2 \
  --set-env-vars="NODE_ENV=production,STORAGE_DRIVER=gcs,GCS_BUCKET_NAME=${PRIMARY_BUCKET},SQL_HOST=/cloudsql/${INSTANCE_CONNECTION_NAME},SQL_USER=${SQL_USER},SQL_DB_NAME=${SQL_DB_NAME},ADMIN_EMAIL=${ADMIN_EMAIL},FIREBASE_PROJECT_ID=${PROJECT_ID},BACKUP_ENABLED=true,BACKUP_DESTINATION=gs://${BACKUP_BUCKET}/archive,BACKUP_RETENTION_DAYS=30,BACKUP_VERSIONING_ENABLED=true,BACKUP_MAX_AGE_HOURS=24" \
  --set-secrets="SQL_PASSWORD=ARCHIVE_SQL_PASSWORD:latest,BACKUP_RUNNER_TOKEN=ARCHIVE_BACKUP_RUNNER_TOKEN:latest"

SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" --region="${REGION}" --format='value(status.url)')"
gcloud run services update "${SERVICE_NAME}" --region="${REGION}" --update-env-vars="APP_URL=${SERVICE_URL}"

echo "[8/9] Concluído. URL do serviço: ${SERVICE_URL}"
echo "[9/9] Próximas etapas automatizáveis com Firebase CLI e variáveis VITE_FIREBASE_*:"
echo "  - Associar Firebase Auth ao projeto ${PROJECT_ID}, ativar provedor Google e autorizar o domínio ${SERVICE_URL#https://}."
echo "  - Configurar o Cloud Run Job com infra/gcp/backup-and-verify.sh e agendamento no Cloud Scheduler."
