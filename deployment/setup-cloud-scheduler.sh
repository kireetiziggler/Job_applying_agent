#!/usr/bin/env bash
set -euo pipefail

# ApplyPilot AI — Optional Google Cloud Scheduler + Cloud Run Job Provisioning Script
# Automatically generates and stores WORKER_SHARED_SECRET in Google Secret Manager
# so you never have to create or manage manual secret values yourself.

PROJECT_ID="${GOOGLE_CLOUD_PROJECT:?Set GOOGLE_CLOUD_PROJECT}"
REGION="${GCP_REGION:-asia-south1}"
JOB_NAME="applypilot-background-worker"
SCHEDULER_NAME="applypilot-hourly-trigger"
SCHEDULER_SA="applypilot-scheduler-sa@${PROJECT_ID}.iam.gserviceaccount.com"
CRON_SCHEDULE="${CRON_SCHEDULE:-0 * * * *}" # Default: every 60 minutes

echo "1. Enabling required Google Cloud APIs..."
gcloud services enable \
  run.googleapis.com \
  cloudscheduler.googleapis.com \
  secretmanager.googleapis.com \
  firestore.googleapis.com \
  artifactregistry.googleapis.com \
  --project="${PROJECT_ID}"

echo "2. Auto-generating WORKER_SHARED_SECRET in Google Secret Manager (if not already present)..."
if ! gcloud secrets describe applypilot-worker-shared-secret --project="${PROJECT_ID}" >/dev/null 2>&1; then
  openssl rand -hex 32 | tr -d '\n' | gcloud secrets create applypilot-worker-shared-secret \
    --data-file=- \
    --replication-policy="automatic" \
    --project="${PROJECT_ID}"
  echo "   Created secret applypilot-worker-shared-secret automatically."
else
  echo "   Secret applypilot-worker-shared-secret already exists."
fi

echo "3. Building and pushing worker image..."
gcloud builds submit \
  --tag "${REGION}-docker.pkg.dev/${PROJECT_ID}/applypilot/worker:latest" \
  --file deployment/Dockerfile.worker \
  --project="${PROJECT_ID}"

echo "4. Deploying Cloud Run Job (${JOB_NAME})..."
gcloud run jobs deploy "${JOB_NAME}" \
  --image "${REGION}-docker.pkg.dev/${PROJECT_ID}/applypilot/worker:latest" \
  --region "${REGION}" \
  --service-account "applypilot-worker-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --set-secrets "GEMINI_API_KEY=applypilot-gemini-api-key:latest,WORKER_SHARED_SECRET=applypilot-worker-shared-secret:latest" \
  --set-env-vars "NODE_ENV=production,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},CLOUD_SCHEDULER_CONFIGURED=true" \
  --max-retries 1 \
  --task-timeout 900s \
  --project="${PROJECT_ID}"

echo "5. Creating single recurring Cloud Scheduler job (${CRON_SCHEDULE})..."
gcloud scheduler jobs create http "${SCHEDULER_NAME}" \
  --location "${REGION}" \
  --schedule "${CRON_SCHEDULE}" \
  --time-zone "Asia/Kolkata" \
  --uri "https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT_ID}/jobs/${JOB_NAME}:run" \
  --http-method POST \
  --oauth-service-account-email "${SCHEDULER_SA}" \
  --project="${PROJECT_ID}"

echo "Cloud Run Job and Cloud Scheduler configured successfully with auto-generated secrets."
