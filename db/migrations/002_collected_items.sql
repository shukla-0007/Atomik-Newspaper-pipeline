-- The week's shared feed items (user decision, 2026-10-02: a weekly paper,
-- with the feeds collected every 4 hours — most feeds only hold hours to a
-- couple of days of items). Shared by every reader: no reader_code. Kept
-- RAW_RETENTION_HOURS (8 days by default), then deleted by the retention purge.
create table collected_items (
  item_id      text primary key,
  source       text not null,
  url          text,
  published_at timestamptz,
  collected_at timestamptz not null default now(),
  item         jsonb not null
);
create index collected_items_published_at_idx on collected_items (published_at);
create index collected_items_collected_at_idx on collected_items (collected_at);
alter table collected_items enable row level security;
