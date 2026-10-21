#!/usr/bin/env bash
# One-time Google Cloud setup for the pipeline (docs/HOSTING.md, step 3).
# Needs: the gcloud CLI, signed in (gcloud auth login), a project with billing on.
# Safe to run again: existing things are left as they are.
#
#   PROJECT_ID=your-project bash deploy/gcp/setup.sh
set -euo pipefail
cd "$(dirname "$0")"
source ./config.sh

gcloud config set project "$PROJECT_ID"
echo "== Turning on the APIs (Cloud Run, Artifact Registry, Cloud Build, Cloud Scheduler, Secret Manager)"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com

echo "== Image repository"
gcloud artifacts repositories describe "$REPO" --location "$REGION" >/dev/null 2>&1 ||
  gcloud artifacts repositories create "$REPO" --repository-format docker --location "$REGION" --description "Atomik News pipeline image"
# Every deploy adds an image and storage over 0.5 GB is billed, so keep only the
# 3 newest (Google applies the policy within about a day).
policy="$(mktemp)"
cat > "$policy" <<'JSON'
[
  {"name": "keep-3-newest", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 3}},
  {"name": "delete-older", "action": {"type": "Delete"}, "condition": {"tagState": "any"}}
]
JSON
gcloud artifacts repositories set-cleanup-policies "$REPO" --location "$REGION" --policy "$policy" --no-dry-run >/dev/null
rm -f "$policy"

echo "== Service accounts"
gcloud iam service-accounts describe "$RUNNER_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create atomik-pipeline --display-name "Atomik News pipeline (runs the jobs)"
gcloud iam service-accounts describe "$SCHEDULER_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create atomik-scheduler --display-name "Atomik News scheduler (starts the jobs)"
# The scheduler may start jobs (Cloud Run's documented role for this).
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$SCHEDULER_SA" --role roles/run.invoker --condition None >/dev/null

echo "== Secrets (created empty; the jobs may read them)"
for name in "${SECRETS[@]}"; do
  gcloud secrets describe "$name" >/dev/null 2>&1 || gcloud secrets create "$name" --replication-policy automatic
  gcloud secrets add-iam-policy-binding "$name" --member "serviceAccount:$RUNNER_SA" --role roles/secretmanager.secretAccessor --condition None >/dev/null
done

cat <<MSG

Done. Now add each secret's value yourself — typed into your terminal, never
pasted into a chat or a file in the repository. For example:

  printf '%s' 'the-value' | gcloud secrets versions add ANTHROPIC_API_KEY --data-file=-
  gcloud secrets versions add DATABASE_CA_CERT --data-file=path/to/supabase-ca.crt

Secrets: ${SECRETS[*]}
Then run: bash deploy/gcp/deploy.sh
MSG
