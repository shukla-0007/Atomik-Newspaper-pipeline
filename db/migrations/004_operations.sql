-- The admin page's health and spending panel (user decision, 2026-10-24):
-- every scheduled job says when it ran and how it went, every paper records
-- its X spend next to its Claude spend, and the operator logs each credit
-- top-up so the page can estimate what's left (neither Anthropic nor X lets
-- other programs read the remaining balance).

-- One row per run of a job: the feed collection, a papers run (run.ts; one
-- per Cloud Run task when a run is split), the weekly database backup. A row
-- left 'running' means the job never finished: it crashed or was killed.
create table job_runs (
  id          bigint generated always as identity primary key,
  job         text not null check (job in ('collect', 'papers', 'backup')),
  status      text not null check (status in ('running', 'ok', 'failed')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  detail      jsonb
);
create index job_runs_job_started_idx on job_runs (job, started_at desc);

-- X's cost for this paper: an estimate from what X returned (X bills per post
-- and per account returned, and the same one only once a day, so it's an
-- upper bound), plus what was read.
alter table issues add column x_cost_usd numeric(10, 4);
alter table issues add column x_reads jsonb; -- { accounts, posts }

-- Credit the operator added to a pay-as-you-go account.
create table top_ups (
  id         bigint generated always as identity primary key,
  service    text not null check (service in ('anthropic', 'x')),
  amount_usd numeric(10, 2) not null check (amount_usd > 0),
  paid_on    date not null,
  note       text,
  added_by   text not null,
  created_at timestamptz not null default now()
);

alter table job_runs enable row level security;
alter table top_ups  enable row level security;
