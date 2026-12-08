# Atomik News: Newspaper Pipeline

**Live demo:** https://atomik-newspaper-pipeline.vercel.app/

> ⚠️ **Status: unfinished client project.** The core pipeline and the subscriber website are built and working, but the project was not taken to a finished, production-ready state. See [Project status](#project-status) for what is done and what is left.

---

## What is this?

Atomik News is a **personalised print newspaper**. Each subscriber gets a **four-page weekly paper** made just for them, built from the **X (Twitter) accounts they follow** and the **websites they read**.

Every week the system collects the reader's sources, picks the biggest stories, writes them up with AI from the original sources, lays them out like a real newspaper, and produces a print-ready PDF.

### What the reader gets

| Page | Section | What's on it |
|------|---------|--------------|
| 1 | **The week's biggest stories** | The story every outlet covered, plus the week's top stories, each with a picture |
| 2 | **From your X feed** | What the accounts you follow said this week, most-shared posts first |
| 3 | **Around the web** | The week from the sites you read, written up short, with quick hits |
| 4 | **The deep dive** | One story told properly from several sources, plus more from the week |

Every page has a **QR code** that opens a links page listing every story on that page, with links back to the original sources.

---

## How it works

```
 Reader's sources            AI writing             Layout               Delivery
┌───────────────────┐   ┌──────────────────┐   ┌───────────────┐   ┌──────────────────┐
│ X accounts        │   │ Rank stories by  │   │ 4-page paper  │   │ PDF + links page │
│ RSS feeds         │──▶│ interest and by  │──▶│ HTML → PDF    │──▶│ stored in        │
│ YouTube           │   │ how many outlets │   │ (Playwright)  │   │ Supabase, email  │
│                   │   │ ran it, write    │   │ + QR codes    │   │ "paper is ready" │
│                   │   │ with Claude      │   │ + pictures    │   │                  │
└───────────────────┘   └──────────────────┘   └───────────────┘   └──────────────────┘
```

1. **Collect:** pulls posts and articles from the reader's X accounts, RSS feeds and YouTube. Raw data is kept for a short time, then cleaned up.
2. **Choose and write:** ranks the week by how many outlets covered a story and how far a post travelled, matched to the reader's interests. Stories are written with Claude (Anthropic API) from the original sources and checked against them. Every story names its source.
3. **Pictures:** a "picture desk" finds and approves up to 16 pictures per paper (web search plus a Claude check). Free stock photos from Pixabay or Pexels are optional.
4. **Design:** the paper is laid out as HTML with newspaper typography (Playfair Display, Source Serif 4, Inter), then rendered to a PDF with Playwright and pdf-lib.
5. **Links page:** a web page per edition lists every printed item with links to its sources. QR codes in the paper point to it.
6. **Deliver:** the PDF and links page are stored in Supabase, and the reader gets a "your paper is ready" email.

---

## The subscriber website

The `web/` folder is the public website, deployed on Vercel (the live demo above). It lets a reader:

- Sign in with their email using a **six-digit code** (no password)
- Set up their paper: their X handle (public posts only) and their topics
- Change interests, topics to leave out, and writing style at any time
- Pause or cancel from their account

The plan is **₹3,000 per month**. Online payment is not built yet, so new subscriptions are confirmed manually.

---

## Tech stack

- **Language:** TypeScript on Node.js
- **AI:** Anthropic Claude (`@anthropic-ai/sdk`)
- **Collecting:** X API (`@xdevplatform/xdk`), `rss-parser`, YouTube
- **Layout and PDF:** Playwright, `pdf-lib`, `qrcode`, `hyphen`, Fontsource fonts
- **Database and storage:** PostgreSQL via Supabase (local Postgres 17 through Docker for development)
- **Email:** Nodemailer (SMTP)
- **Website:** Next.js on Vercel
- **Hosted runs:** Google Cloud Run Jobs and GitHub Actions

---

## Project structure

```
.github/workflows/   Scheduled automation (GitHub Actions)
data/                Reader profiles (data/readers/<code>.json) and local output
db/migrations/       Database schema migrations
deploy/gcp/          Google Cloud Run deployment files
docs/                Extra documentation, including hosting
src/                 The pipeline: ingest, write, design, database, email
supabase/            Supabase project config
test-fixtures/       Test scripts and sample data
web/                 Subscriber website (Vercel)
Dockerfile           Container image for hosted runs
docker-compose.yml   Local Postgres for development
.env.example         Every setting, with comments
```

---

## Running it locally

**You will need:** Node.js 20+ (or newer), an Anthropic API key, and Docker (only if you want a local database).

```bash
# 1. Install
npm install
npx playwright install chromium

# 2. Configure
cp .env.example .env
# Open .env and add at least ANTHROPIC_API_KEY

# 3. Build papers
npm run run
```

With no `DATABASE_URL` set, readers are read from JSON files in `data/readers/` and output is saved to `data/output/`, so no database is needed to try it.

### Using a local database (optional)

```bash
docker compose up -d          # start Postgres 17
npm run db:migrate            # create tables
npm run db:import-readers     # copy data/readers/*.json into the database
```

### Useful commands

| Command | What it does |
|---------|--------------|
| `npm run run` | Build papers for readers |
| `npm run collect` | Collect source data only |
| `npm run report` | Generate a run report |
| `npm run design:preview` | Preview the paper layout |
| `npm run design:render` | Render the paper to PDF |
| `npm run storage:setup` | Set up the Supabase storage bucket |
| `npm run typecheck` | Type-check the code |
| `npm run test:checks` | Run the quality-check self-test |
| `npm run test:<name>` | Run one test (guards, feeds, links, images, stories, weekly, and more; see `package.json`) |

---

## Important settings

All settings are documented in [`.env.example`](.env.example). The ones that matter most:

- **`ANTHROPIC_API_KEY`:** required for AI writing.
- **`X_INGEST_ENABLED`:** X charges per post read, so X collection is **off by default**. Turn it on only when you are ready to pay for it. `X_MAX_FOLLOWED_ACCOUNTS` and `X_MAX_POSTS_PER_ACCOUNT` cap the cost per reader.
- **`DATABASE_URL`:** leave empty to use local JSON files.
- **`SUPABASE_URL` / `SUPABASE_SECRET_KEY`:** needed to store PDFs and links pages online. Never commit these.
- **`SMTP_USER` / `SMTP_PASS`:** needed to send emails.
- **`PICTURE_DESK=off`:** turns off AI picture search to save cost.

Never commit your real `.env` file. It is already in `.gitignore`.

---

## Project status

**This is an unfinished client project.** It started as a "Stage 1" zero-cost local prototype and grew into a hosted pipeline with a public website, but it was not completed.

**Working:**
- Collecting from X, RSS and YouTube
- Story ranking and AI writing with source checking
- Four-page newspaper layout and PDF output with QR codes
- Picture desk, links pages, and email notifications
- Subscriber website with email-code sign-in and a landing page
- Database, storage, and hosted-run setup (Supabase, Cloud Run, GitHub Actions)
- A large set of automated tests

**Not finished:**
- **Online payments:** subscriptions are confirmed by hand for now
- **Email intake** as a source: planned for a later stage
- **Production hardening:** the project has not been taken through a full production rollout
- **Real print and delivery:** the output is a print-ready PDF; physical printing and posting are not automated

---

## About

Built for Atomik News ([atomikgrowth.com](https://atomikgrowth.com)), Tech Media & Distribution.
