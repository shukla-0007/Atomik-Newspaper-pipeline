# Hosting Atomik News

How the whole system runs, and how to set it up. Decided 2026-10-03; the
payment gateway and delivery come later.

**Free plans until scaling (user decision, 2026-10-22).** The same stack runs on
free plans for the first 15-20 readers; only Claude and X are paid. Upgrade
when the "When to upgrade" list below says so. Nothing in the code changes.

## What runs where

| Part | Where | What it does |
|---|---|---|
| Subscribers' website (`web/`) | **Vercel**: Hobby (free) now, Pro later | Sign-in by emailed code, paper set-up, account page, admin page, links pages (`/l/<page>`) |
| Database, sign-in, files | **Supabase**: free now, Pro later | Postgres (readers, subscriptions, papers), Auth (email codes), Storage (PDFs, links pages, run logs) |
| The pipeline (`src/`, `Dockerfile`) | **Google Cloud Run Jobs**, started by **Cloud Scheduler** (pay per use; free at this size) | `atomik-collect` every 4 hours; `atomik-weekly` Sunday 21:30 IST |
| Sign-in emails | **Gmail SMTP** now (an app password on your Gmail) | Sends the 6-digit sign-in codes |
| Tests, image check, backup | **GitHub Actions** (`ci.yml`, `backup.yml`) | Every push: tests, website build, pipeline image build. Every Monday 03:10 IST: an encrypted database backup |

Everything runs in **Tokyo**, next to the Supabase database (`ap-northeast-1`):
Cloud Run in `asia-northeast1` (`deploy/gcp/config.sh`), the website's server code
in `hnd1` (`web/vercel.json`). Each page makes several database calls, so this
matters more than being close to readers.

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

1. **Supabase**: the existing project, on the free plan for now. It pauses
   after a week without use; the 4-hourly collection keeps it awake.
2. **Google Cloud**: a project with billing on (a card is required even though
   this stays within the free allowance), a **budget alert** (for example $5 a
   month), and the `gcloud` CLI on your computer.
3. **Vercel**: a Hobby (free) account signed in with the GitHub account that
   owns the repository. Hobby can't connect repositories owned by a GitHub
   organisation; `shukla-0007` is a personal account, so this works.
4. **Gmail**: 2-Step Verification on, then an **app password**
   (Google Account → Security → App passwords). Keep it in your password
   manager; changing your Google password revokes it.
5. Optional: a free **healthchecks.io** check. A domain is optional too; the
   site works at `https://<project>.vercel.app`.

## Step 1 — Database

Run the migrations against the production database (adds accounts,
subscriptions, the event log, storage columns on `issues`, and the admin
page's job records, X costs and top-up log):

```bash
DATABASE_URL='<Supabase session pooler string>' DATABASE_CA_CERT="$(cat supabase-ca.crt)" npm run db:migrate
```

Then, once, add the per-stage cost split to papers recorded before 2026-10-24:

```bash
DATABASE_URL='<Supabase session pooler string>' DATABASE_CA_CERT="$(cat supabase-ca.crt)" npm run db:backfill-stages
```

Existing readers (R000-R002) stay as they are, with no subscription. The admin
page lists them as "set up by hand".

Apply new migrations before running new pipeline code: each paper is saved with
the columns the latest migration adds.

## Step 2 — Storage

```bash
SUPABASE_URL='https://<project>.supabase.co' SUPABASE_SECRET_KEY='<secret key>' npm run storage:setup
```

This creates the private bucket `editions`. Readers get their PDF through a
link that works for five minutes; the bucket itself is never public.

## Step 3 — Sign-in emails (Supabase dashboard)

1. **Authentication → Emails → SMTP settings**: turn on custom SMTP.
   - Host `smtp.gmail.com`, port `465` (or `587`).
   - Username and sender email: your Gmail address. Sender name: Atomik News.
   - Password: the app password, typed in the dashboard yourself.
   - Gmail sends up to 500 emails a day. Supabase's own limit with custom SMTP
     starts at 30 an hour (Authentication → Rate Limits). Both are far above 20 readers.
   - The pipeline uses the same app password (`SMTP_PASS`, step 4) for "your
     paper is ready" emails and for alerts to you.
2. **Authentication → Emails → Templates**: for both **Magic link** and
   **Confirm signup**, set the subject to "Your Atomik News sign-in code" and
   the body to `supabase/templates/code.html`. It shows `{{ .Token }}`, the
   6-digit code the website asks for.
3. **Authentication → Sign In / Providers → Email**: set **Email OTP Length**
   to **6**. The website accepts exactly six digits, and newer Supabase
   projects send 8 by default (found on 2026-10-25).
4. **Authentication → URL configuration**: Site URL = your website's address.
5. **If sending fails** ("Error sending confirmation email"), the reason is in
   Logs & Analytics → Auth. `535 Username and Password not accepted` means the
   SMTP Username or Password doesn't match: the username must be the Gmail
   account that made the app password, and the password goes in without spaces
   (watch for the browser filling the form in).

## Step 4 — The pipeline on Google Cloud

Edit `deploy/gcp/config.sh` (project, region, website and Supabase addresses,
`SMTP_USER` = your Gmail address, and `OPERATOR_EMAIL` if alerts should go
somewhere else), then:

```bash
bash deploy/gcp/setup.sh
```

This turns on the APIs and creates the image repository (it keeps only the 3
newest images, so storage stays at cents a month), two service accounts and
empty secrets. The free allowance covers 6 secret versions: when you replace a
secret's value, disable the old version. Add each secret's value **in your own terminal**. Never put
one in a chat or a file in the repository:

```bash
printf '%s' 'value' | gcloud secrets versions add ANTHROPIC_API_KEY --data-file=-
```

The secrets are `ANTHROPIC_API_KEY`, `X_API_BEARER_TOKEN`, `DATABASE_URL`
(the session pooler string), `DATABASE_CA_CERT`, `SUPABASE_SECRET_KEY`,
`PIXABAY_API_KEY` and `SMTP_PASS` (the Gmail app password, without spaces).
Then deploy:

```bash
bash deploy/gcp/deploy.sh
```

Cloud Build builds the image (nothing is built on your computer). The script
deploys both jobs and schedules the 4-hourly collection. **The weekly build
isn't scheduled until you say so**, because it spends real money.

1. Try one free run first, with no Claude calls and no X reads. `--sample-x`
   matters: the job reads live X (`X_INGEST_ENABLED=true`), which is billed, and
   a run without it also saves fallback papers to the real database. With it,
   nothing is saved or uploaded:
   ```bash
   gcloud run jobs execute atomik-weekly --region asia-northeast1 --args="src/run.ts,--sample-x"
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
   `web/vercel.json` runs the server code in Tokyo (`hnd1`); Hobby allows one region.
2. Add the variables from `web/.env.example`:
   - `DATABASE_URL` is Supabase's **transaction pooler** string (port 6543), with `DATABASE_CA_CERT`.
   - `ADMIN_EMAILS` lists who may open `/admin`.
   - `X_API_BEARER_TOKEN` checks that new handles are real; each check costs about $0.01, and each person gets 10 a day. The admin page also uses it to read X's post counter.
   - Optional, for `/admin/system`: `ANTHROPIC_ADMIN_KEY`, an Admin API key (Claude Console → Settings → Admin keys; only an organisation admin can create one; an ordinary API key is refused), shows Anthropic's own spend figures. `ANTHROPIC_WORKSPACE_ID` (`wrkspc_…`) shows the newspaper workspace's share. Set `SUPABASE_PLAN=pro` after upgrading Supabase.
3. The address is `https://<project>.vercel.app` (or your domain, if you add
   one). Set it as `SITE_URL` in `deploy/gcp/config.sh` and re-run `deploy.sh`
   (the printed QR codes point at `SITE_URL/l/…`), and as the Site URL in
   Supabase (step 3).

**If Vercel blocks a deployment** with "commit author does not have contributing
access": Hobby only deploys commits from the account owner. Vercel says commits
by Claude Code don't need a seat, but some Hobby users still report blocks over
a `Co-Authored-By` line in commit messages, so commits leave that line out
(since 2026-10-22). If it happens anyway, contact Vercel support, or deploy with
the Vercel CLI from GitHub Actions instead. Nothing in the website changes
either way.

**Capacity on Hobby** (Vercel's limits page, 2026-10-22): 1,000,000 function
calls, 4 hours of CPU, 360 GB-hours of memory and 100 GB of transfer a month;
100 deployments a day. PDFs are downloaded straight from Supabase, not through
Vercel. 20 readers use a tiny fraction of this.

## Step 6 — Alerts

**Built in:** the pipeline emails you (`OPERATOR_EMAIL`, else `SMTP_USER`) when
something needs a look. It checks after every feed collection and every papers
run. One email lists everything new, and an ongoing problem is repeated at
most daily:
- a papers run that failed, never finished (over 3 hours), or gave a reader
  the fallback edition (real Claude runs only, never free test runs);
- no feed collection for over 9 hours;
- a failed backup, or none for over 8 days;
- the database or storage at 90% of the plan;
- Claude or X credit for less than a week of papers (needs the top-up log);
- "your paper is ready" emails that failed.

Every email is logged (`email_log`), so a reader hears about each paper once
and you hear about each problem once. Two things can't email themselves, so
they need the outside checks below: collection stopping altogether, and the
weekly run never starting.

- **Cloud Run**: in Monitoring, create an alert policy on Cloud Run job
  executions that fail (`run.googleapis.com/job/completed_execution_count`,
  result = failed), with email notification.
- **healthchecks.io**: create a weekly check (grace period about 3 hours) and set
  `HEALTHCHECK_URL` in `deploy/gcp/config.sh`. It alerts if Sunday's run never
  starts, fails, or never finishes. A second check (every 4 hours, grace about
  2 hours) in `COLLECT_HEALTHCHECK_URL` covers the feed collection.
- **Spending caps**: set one in Anthropic's console and on X's developer
  console, and a budget alert in Google Cloud Billing.

## Step 7 — Backups

Supabase's free plan keeps no backups, so `.github/workflows/backup.yml` makes
one every Monday at 03:10 IST, after the weekly papers. It uses Supabase's own
method (`supabase db dump`: roles, schema, and data including sign-in accounts),
encrypts the files with a passphrase only you hold, and keeps each backup for 90
days as a private artifact of the run (about 1 MB each). Files in Storage (the
PDFs) are not included.

1. Make a long passphrase in your password manager. **Without it the backups
   can't be opened.** Then, in your own terminal:
   ```bash
   gh secret set BACKUP_PASSPHRASE
   ```
   and paste it at the prompt. The job also uses the `DATABASE_URL` secret that
   collect already has.
2. Run it once by hand: Actions → Database backup → Run workflow. Each backup
   also records itself for the admin page.

To restore (into a new Supabase project, or the same one after a disaster):

```bash
gh run download <run-id> -n atomik-db-<date>         # or download it from the run's page
brew install gnupg                                   # once
gpg -d atomik-db-<date>.tar.gz.gpg | tar -xzf -      # asks for the passphrase
/opt/homebrew/opt/postgresql@18/bin/psql --single-transaction --variable ON_ERROR_STOP=1 \
  --file roles.sql --file schema.sql --command 'SET session_replication_role = replica' \
  --file data.sql --dbname '<the session pooler string of the project to restore into>'
```

Use psql 17 or newer. Then run `npm run storage:setup` against that project and
point the `DATABASE_URL` secrets (GitHub, Google Cloud, Vercel) at it. Past
papers' PDFs aren't in the backup; new papers are stored as usual.

## The admin page: system and spending

`/admin/system` (admins only; the main admin page links to it and warns when a
part needs a look) shows:

- **Health** of each part: feed collection, weekly papers, the backup, database
  and storage space, sign-in, and the credit left. Each job records when it
  started and finished (`job_runs`); one that never finishes shows as a problem.
- **Spending** by run, by reader, by pipeline stage (choosing stories, writing,
  fact-checking, the picture desk, reading X, …) and in total. Claude costs are
  measured from every call; X costs are estimates that can only be too high.
- **Anthropic's own figures** and **X's post counter**, when connected (step 5).
- **The top-up log.** Neither Anthropic nor X lets programs read the remaining
  balance, so enter each top-up: the first time, the balance each console shows
  today, dated today. The page then estimates what's left and how many weeks of
  papers that is.

**"Your paper is ready" emails:** as soon as each paper is stored, the weekly
job (`READER_EMAILS=true`) emails that reader, once per paper, from your Gmail.
The email has a download link that works for 7 days, plus links to their
account, the edition's links page and the feedback form. Readers set up by hand
(no website account) get no email.

**Reader feedback** is on the main admin page. Readers rate each paper (from
"Loved it" to "Not for me", with an optional comment) on the form its links
page leads to: `/feedback/<links page name>`, no sign-in needed. They can also
rate it from their account page. The admin page lists the latest feedback, adds
a rating column to the latest edition, and shows that edition's average.

## Costs (infrastructure only)

**Now (free plans):** $0 for Supabase, Vercel and GitHub. Google Cloud: the
weekly run for 20 readers plus 180 collections a month use roughly 13-18% of
Cloud Run's free allowance; 2 schedules (3 are free) and Cloud Build (2,500
free minutes a month) cost nothing. 7 secret versions are one over the free 6:
about $0.06 a month. The pipeline
image is larger than Artifact Registry's free 0.5 GB, so storing it costs a few
cents a month.

**When to upgrade:**
- **Supabase Pro ($25 a month):** before taking real payments (daily backups),
  or when Storage nears 1 GB. A paper is about 2.5 MB, so 20 readers fill 1 GB
  in about 4-5 months: upgrade, or delete old PDFs, before then.
- **Vercel Pro ($20 a month):** if Vercel enforces its non-commercial rule for
  Hobby, or if usage nears the Hobby limits.
- **Cloud Run:** costs grow with readers on their own; nothing to buy. Roughly
  $15 a month at 500 readers (estimate; check the first bills).

Content costs are separate and far larger: Claude and X, about $3 per reader
per week.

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
- A clean-up of old PDFs and links pages in storage (not wanted for now,
  2026-10-22; see "When to upgrade").
