-- Emails the system sends (user decision, 2026-10-24): "your paper is ready"
-- to each reader, and alerts to the operator when something needs a look.
-- Every send is logged, so a paper is announced once and an alert isn't
-- repeated every 4 hours. Kept 180 days (it holds email addresses).

create table email_log (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('paper_ready', 'alert')),
  key        text not null, -- paper_ready: '<reader>/<date>'; alert: what it's about, e.g. 'papers-failed:42'
  recipient  text not null,
  subject    text not null,
  status     text not null check (status in ('sent', 'failed')),
  error      text,
  sent_at    timestamptz not null default now()
);
-- One "your paper is ready" per paper, however often a run is retried.
create unique index email_log_paper_once on email_log (key) where kind = 'paper_ready' and status = 'sent';
create index email_log_kind_key_idx on email_log (kind, key, sent_at desc);

alter table email_log enable row level security;
