# Hosting Atomik News

How the whole system runs in production, and how to set it up. Decided
2026-10-03; the payment gateway and delivery come later.

## What runs where

| Part | Where | What it does |
|---|---|---|
| Subscribers' website (`web/`) | **Vercel** (Pro plan — the free plan forbids commercial use) | Sign-in by emailed code, paper set-up, account page, admin page, links pages (`/l/<page>`) |
| Database, sign-in, files | **Supabase** (Pro plan) | Postgres (readers, subscriptions, papers), Auth (email codes), Storage (PDFs, links pages, run logs) |
| The pipeline (`src/`, `Dockerfile`) | **Google Cloud Run Jobs**, started by **Cloud Scheduler** | `atomik-collect` every 4 hours; `atomik-weekly` Sunday 21:30 IST |
| Tests and image check | **GitHub Actions** (`.github/workflows/ci.yml`) | Every push: tests, website build, pipeline image build |

The website and the pipeline never call each other. They share the database:
the website writes readers and subscriptions; the pipeline builds a paper for
every reader whose status is `active` and records each paper (status, PDF
location, links page, cost) in `issues`.

A subscription starts **awaiting payment**. An admin activates it at `/admin`
after confirming payment (no gateway yet); that sets the reader `active`. When
the paid period ends, the next weekly run moves it back to awaiting payment.

## What makes it hard to break

- **A run that crashes resumes.** Cloud Run retries a failed task (up to 2
  times). The retry skips every reader whose paper is already built and
  stored (`RUN_RESUME=true`), so nothing is built or paid for twice.
- **Each paper is safe as soon as it's built.** Its PDF and links page go to
  storage before the paper is recorded, so a recorded paper always has both.
- **Big runs split across machines.** Set `TASKS` in `deploy/gcp/config.sh`
  above 1: each task builds its own share of readers and retries on its own.
- **No reader is skipped.** If writing fails, the reader still gets the
  fallback edition (unchanged pipeline behaviour).
- **You hear about failures.** A failed task shows in Cloud Run and can email
  you (step 6); `HEALTHCHECK_URL` alerts if the Sunday run never finishes.

## Before you start (accounts only you can create)

1. **Supabase**: upgrade the existing project to **Pro** (daily backups; no pausing).
2. **Google Cloud**: a project with billing on, and the `gcloud` CLI on your computer.
3. **Vercel**: an account on the **Pro** plan, connected to the GitHub repository.
4. **A domain** for the website (for example `atomiknews.com`).
5. **An email-sending service** for the sign-in codes (Resend, Postmark or
   Amazon SES). Supabase's built-in email is for testing only and sends very few.
6. Optional: a free **healthchecks.io** check.

## Step 1 — Database

Run the migrations against the production database (adds accounts,
subscriptions, the event log, and storage columns on `issues`):

```bash
DATABASE_URL='<Supabase session pooler string>' DATABASE_CA_CERT="$(cat supabase-ca.crt)" npm run db:migrate
```

Existing readers (R000-R002) stay as they are, with no subscription. The admin
page lists them as "set up by hand".

## Step 2 — Storage

```bash
SUPABASE_URL='https://<project>.supabase.co' SUPABASE_SECRET_KEY='<secret key>' npm run storage:setup
```

This creates the private bucket `editions`. Readers get their PDF through a
link that works for five minutes; the bucket itself is never public.

## Step 3 — Sign-in emails (Supabase dashboard)

1. **Authentication → Emails → SMTP settings**: enter your email service's details.
2. **Authentication → Emails → Templates**: for both **Magic link** and
   **Confirm signup**, set the subject to "Your Atomik News sign-in code" and
   the body to `supabase/templates/code.html`. It shows `{{ .Token }}`, the
   6-digit code the website asks for.
3. **Authentication → URL configuration**: Site URL = your website's address.

## Step 4 — The pipeline on Google Cloud

Edit `deploy/gcp/config.sh` (project, region, website and Supabase addresses), then:

```bash
bash deploy/gcp/setup.sh
```

This turns on the APIs and creates the image repository, two service accounts
and empty secrets. Add each secret's value **in your own terminal**. Never put
one in a chat or a file in the repository:

```bash
printf '%s' 'value' | gcloud secrets versions add ANTHROPIC_API_KEY --data-file=-
```

The secrets are `ANTHROPIC_API_KEY`, `X_API_BEARER_TOKEN`, `DATABASE_URL`
(the session pooler string), `DATABASE_CA_CERT`, `SUPABASE_SECRET_KEY` and
`PIXABAY_API_KEY`. Then deploy:

```bash
bash deploy/gcp/deploy.sh
```

Cloud Build builds the image (nothing is built on your computer). The script
deploys both jobs and schedules the 4-hourly collection. **The weekly build
isn't scheduled until you say so**, because it spends real money.

1. Try one free run first, with no Claude calls:
   ```bash
   gcloud run jobs execute atomik-weekly --region asia-south1 --args="src/run.ts,--resume"
   ```
2. When you're ready for the real thing:
   ```bash
   ENABLE_WEEKLY=true bash deploy/gcp/deploy.sh
   ```
3. Then switch off the GitHub schedules, so feeds aren't collected twice:
   ```bash
   gh workflow disable "Collect feeds"
   ```
   Leave the repository variable `WEEKLY_RUN_ENABLED` unset, so GitHub never builds papers.

Re-run `deploy.sh` after every pipeline change.

## Step 5 — The website on Vercel

1. Import the repository in Vercel and set **Root Directory** to `web`.
2. Add the variables from `web/.env.example`:
   - `DATABASE_URL` is Supabase's **transaction pooler** string (port 6543), with `DATABASE_CA_CERT`.
   - `ADMIN_EMAILS` lists who may open `/admin`.
   - `X_API_BEARER_TOKEN` checks that new handles are real; each check costs about $0.01, and each person gets 10 a day.
3. Add your domain. Make sure `SITE_URL` in `deploy/gcp/config.sh` matches it, then re-run `deploy.sh`. The printed QR codes point at `SITE_URL/l/…`.

## Step 6 — Alerts

- **Cloud Run**: in Monitoring, create an alert policy on Cloud Run job
  executions that fail (`run.googleapis.com/job/completed_execution_count`,
  result = failed), with email notification.
- **healthchecks.io**: create a weekly check (grace period about 3 hours) and set
  `HEALTHCHECK_URL` in `deploy/gcp/config.sh`. It alerts if Sunday's run never
  starts, fails, or never finishes.
- **Spending caps**: set one in Anthropic's console and on X's developer
  console, and a budget alert in Google Cloud Billing.

## Costs (infrastructure only)

Supabase Pro about $25 a month, Vercel Pro $20 a month. Cloud Run should stay
close to free at 100 readers a week: one 4-CPU, 8 GB task for about 75 minutes
fits Google's free monthly allowance. It's roughly $15 a month at 500 readers.
This is an estimate; check the first bills. Content costs are separate and far
larger: Claude and X, about $3 per reader per week.

## Local development

```bash
supabase start -x realtime,studio,edge-runtime,logflare,vector,imgproxy,supavisor,postgres-meta
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres DATABASE_CA_CERT= npm run db:migrate
# then fill web/.env.local from web/.env.example with the values `supabase status` prints
npm --prefix web run dev -- -p 3100
```

- Sign-in codes arrive in the local inbox at http://127.0.0.1:54324.
- To build papers into local storage for free, add `X_INGEST_ENABLED=false`, the local `SUPABASE_URL` and `SUPABASE_SECRET_KEY`, `LINKS_HOST=website` and `LINKS_BASE_URL=http://localhost:3100/l` to a run.
- `supabase stop` stops the local copy. Its Docker images use about 7 GB of disk.

## Not built yet

- The payment gateway (Razorpay or Stripe). Admin activation stands in for it.
- Delivery: addresses, and the print partner hand-off.
- The real terms and privacy policy. `/terms` and `/privacy` are marked drafts.
- A clean-up of old PDFs and links pages in storage.
