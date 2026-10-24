#!/usr/bin/env bash
# Builds the pipeline image and (re)deploys the two Cloud Run jobs and their
# schedules (docs/HOSTING.md, step 4). Run after setup.sh, and again after
# every change to the pipeline. Safe to run again.
#
#   PROJECT_ID=your-project SITE_URL=https://your-site SUPABASE_URL=https://x.supabase.co bash deploy/gcp/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
source deploy/gcp/config.sh

TAG="$(git rev-parse --short HEAD)"
echo "== Building ${IMAGE}:${TAG} with Cloud Build (nothing is built on this machine)"
gcloud builds submit --project "$PROJECT_ID" --region "$REGION" --tag "${IMAGE}:${TAG}" .

secrets=""
for name in "${SECRETS[@]}"; do secrets+="${name}=${name}:latest,"; done
secrets="${secrets%,}"

common_env="SUPABASE_URL=${SUPABASE_URL},STORAGE_BUCKET=editions,PAPER_TIME_ZONE=Asia/Kolkata,RSS_LOOKBACK_HOURS=168,YOUTUBE_LOOKBACK_HOURS=168,RAW_RETENTION_HOURS=192,SITE_URL=${SITE_URL},SMTP_USER=${SMTP_USER},OPERATOR_EMAIL=${OPERATOR_EMAIL}"

echo "== Job: atomik-weekly (the papers)"
gcloud run jobs deploy atomik-weekly \
  --project "$PROJECT_ID" --region "$REGION" \
  --image "${IMAGE}:${TAG}" \
  --service-account "$RUNNER_SA" \
  --tasks "$TASKS" --parallelism "$TASKS" --max-retries 2 --task-timeout 3h \
  --cpu "$CPU" --memory "$MEMORY" \
  --args "src/run.ts,--ai,--resume" \
  --set-env-vars "${common_env},X_INGEST_ENABLED=true,X_LOOKBACK_HOURS=168,X_MAX_POSTS_PER_ACCOUNT=20,X_MAX_FOLLOWED_ACCOUNTS=35,RUN_CONCURRENCY=${RUN_CONCURRENCY},RUN_RESUME=true,LINKS_HOST=website,LINKS_BASE_URL=${SITE_URL}/l,HEALTHCHECK_URL=${HEALTHCHECK_URL},READER_EMAILS=true" \
  --set-secrets "$secrets" \
  --labels app=atomik-news

echo "== Job: atomik-collect (the feeds, every 4 hours)"
gcloud run jobs deploy atomik-collect \
  --project "$PROJECT_ID" --region "$REGION" \
  --image "${IMAGE}:${TAG}" \
  --service-account "$RUNNER_SA" \
  --tasks 1 --max-retries 1 --task-timeout 15m \
  --cpu 1 --memory 1Gi \
  --args "src/collect.ts" \
  --set-env-vars "${common_env},COLLECT_HEALTHCHECK_URL=${COLLECT_HEALTHCHECK_URL}" \
  --set-secrets "DATABASE_URL=DATABASE_URL:latest,DATABASE_CA_CERT=DATABASE_CA_CERT:latest,SMTP_PASS=SMTP_PASS:latest" \
  --labels app=atomik-news

schedule() { # name job cron
  local uri="https://run.googleapis.com/v2/projects/${PROJECT_ID}/locations/${REGION}/jobs/$2:run"
  if gcloud scheduler jobs describe "$1" --location "$REGION" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "$1" --location "$REGION" --schedule "$3" --time-zone "$SCHEDULE_TIME_ZONE" --uri "$uri" --http-method POST --oauth-service-account-email "$SCHEDULER_SA"
  else
    gcloud scheduler jobs create http "$1" --location "$REGION" --schedule "$3" --time-zone "$SCHEDULE_TIME_ZONE" --uri "$uri" --http-method POST --oauth-service-account-email "$SCHEDULER_SA"
  fi
}
echo "== Schedules (${SCHEDULE_TIME_ZONE})"
schedule atomik-collect-every-4h atomik-collect "$COLLECT_SCHEDULE"
if [[ "${ENABLE_WEEKLY:-false}" == "true" ]]; then
  schedule atomik-weekly-sunday atomik-weekly "$WEEKLY_SCHEDULE"
else
  echo "   The weekly build is NOT scheduled (it spends real money). When you're ready:"
  echo "   ENABLE_WEEKLY=true bash deploy/gcp/deploy.sh   — or start one by hand: gcloud run jobs execute atomik-weekly --region $REGION"
fi
echo "Deployed ${TAG}."
