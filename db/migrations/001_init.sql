-- Pilot schema (10-20 readers). Mirrors the brief's data model (Readers,
-- Issues, Stories) plus a short-lived raw source-item table, with the
-- brief's retention rules: raw items deleted after 48h, full edition content
-- after 30 days, story metadata (headline, URL) kept longer. Feedback and the
-- versioned Editor's Brief come later, when those features exist.
--
-- Row level security is enabled on every table with no policies. Supabase
-- exposes the public schema through its web Data API; RLS with no policies
-- means that API can read nothing. The pipeline connects as the table owner,
-- which RLS doesn't restrict.

create table readers (
  reader_code         text primary key check (reader_code ~ '^[A-Za-z0-9_-]+$'),
  name                text not null,
  plus_address        text,                                -- email intake is a later stage; empty until then
  time_zone           text not null default 'Asia/Kolkata',
  interests           text[] not null default '{}',
  topics_to_skip      text[] not null default '{}',
  tone                text not null default '',
  x_handle            text check (x_handle ~ '^[A-Za-z0-9_]{1,15}$'), -- no leading @
  youtube_channel_ids text[] not null default '{}',
  status              text not null default 'active' check (status in ('active', 'paused')),
  forward_confirmed   boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- One row per reader per night. Unique (reader_code, edition_date) makes a
-- re-run of the same night overwrite, not duplicate (the brief's idempotency rule).
create table issues (
  id              bigint generated always as identity primary key,
  reader_code     text not null references readers (reader_code) on delete cascade,
  edition_date    date not null,
  issue_number    integer,
  status          text not null check (status in ('built', 'fallback', 'failed')),
  fallback_reason text,
  page_count      integer,
  pdf_path        text,
  checks          jsonb,          -- CheckResult[]
  checks_passed   integer,
  checks_failed   integer,
  fact_check      jsonb,          -- { totalStories, revisedStories }
  cost_usd        numeric(10, 4), -- measured from API usage; null in mock mode
  usage           jsonb,          -- per-call usage breakdown
  edition         jsonb,          -- full Edition JSON; nulled after 30 days
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (reader_code, edition_date)
);

-- Story metadata only (no body text), kept after the edition content expires.
create table stories (
  issue_id    bigint not null references issues (id) on delete cascade,
  position    integer not null,
  section     text not null,
  headline    text not null,
  source_url  text,
  source_type text,
  primary key (issue_id, position)
);

-- Raw ingested items per reader per night. Short-lived: purged after 48h.
create table source_items (
  reader_code  text not null references readers (reader_code) on delete cascade,
  edition_date date not null,
  item_id      text not null,
  source       text not null,
  url          text,
  author       text,
  title        text,
  body         text not null,
  published_at timestamptz,
  fetched_at   timestamptz not null default now(),
  primary key (reader_code, edition_date, item_id)
);
create index source_items_fetched_at_idx on source_items (fetched_at);

alter table readers      enable row level security;
alter table issues       enable row level security;
alter table stories      enable row level security;
alter table source_items enable row level security;
