# Settings for the Google Cloud deploy scripts (docs/HOSTING.md). Edit these
# once; setup.sh and deploy.sh read them. Nothing secret goes in this file —
# secrets live in Google Secret Manager (setup.sh creates them, you add values).

PROJECT_ID="${PROJECT_ID:-atomik-news}"          # your Google Cloud project id
REGION="${REGION:-asia-northeast1}"              # Tokyo: next to the Supabase project (ap-northeast-1); same Tier 1 price as Mumbai
REPO="atomik"                                    # Artifact Registry repository for the image
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/pipeline"

RUNNER_SA="atomik-pipeline@${PROJECT_ID}.iam.gserviceaccount.com"     # runs the jobs; reads the secrets
SCHEDULER_SA="atomik-scheduler@${PROJECT_ID}.iam.gserviceaccount.com" # starts the jobs on schedule

# The website's address (for now the Vercel one, https://<project>.vercel.app):
# the printed QR codes point at <SITE_URL>/l/<page>.
SITE_URL="${SITE_URL:-https://atomik.example}"
SUPABASE_URL="${SUPABASE_URL:-https://YOUR-PROJECT.supabase.co}"

# The weekly build: Sunday 21:30 IST, covering Monday to Sunday (user decision, 2026-10-02).
WEEKLY_SCHEDULE="30 21 * * 0"
# Feed collection every 4 hours (feeds only hold hours to a couple of days of items).
COLLECT_SCHEDULE="15 */4 * * *"
SCHEDULE_TIME_ZONE="Asia/Kolkata"

# One machine builds RUN_CONCURRENCY readers at a time. Raise TASKS to split a
# big run across machines (each task builds its share and retries on its own).
TASKS=1
RUN_CONCURRENCY=16
CPU=4
MEMORY=8Gi

# Secrets the jobs read (setup.sh creates them empty; add a value to every one
# yourself — a job won't deploy while a secret it reads has none).
SECRETS=(ANTHROPIC_API_KEY X_API_BEARER_TOKEN DATABASE_URL DATABASE_CA_CERT SUPABASE_SECRET_KEY PIXABAY_API_KEY)

# Optional: a healthchecks.io (or similar) check address. The weekly run pings
# it when it starts and ends; a missed or failed ping emails you.
HEALTHCHECK_URL="${HEALTHCHECK_URL:-}"
