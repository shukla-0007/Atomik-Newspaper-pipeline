-- The subscribers' website (user decisions, 2026-10-03): readers sign in with
-- an emailed code, set up their paper, and subscribe at ₹3,000 a month (a
-- placeholder price). The payment gateway is chosen later: until then the
-- operator activates each subscription by hand in the website's admin page,
-- and no paper is built — nothing is spent — before that.
--
-- The website's server code is the only client of these tables; it connects
-- the way the pipeline does. RLS with no policies keeps Supabase's public Data
-- API out, as on every other table. Plain Postgres only: nothing here refers
-- to Supabase's own schemas, so the local docker-compose database migrates too.

-- A paper is built only while its reader is 'active' (the pipeline's rule,
-- unchanged). Website sign-ups start 'pending'; 'cancelled' ends a subscription.
alter table readers drop constraint readers_status_check;
alter table readers add constraint readers_status_check check (status in ('pending', 'active', 'paused', 'cancelled'));

-- Website sign-ups are R100, R101, … (R000-R099 stay free for hand-made and test readers).
create sequence reader_code_seq start 100;

-- One per signed-in person. user_id is their Supabase Auth user id.
create table accounts (
  user_id           uuid primary key,
  email             text not null unique,
  reader_code       text unique references readers (reader_code) on delete set null,
  terms_accepted_at timestamptz,
  x_consent_at      timestamptz, -- agreed that their public X posts and follows are read to choose their stories
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- One per reader. The price is what the reader was shown when they subscribed.
create table subscriptions (
  reader_code        text primary key references readers (reader_code) on delete cascade,
  plan               text not null default 'monthly',
  price_inr          integer not null check (price_inr > 0),
  status             text not null check (status in ('awaiting_payment', 'active', 'paused', 'cancelled')),
  current_period_end timestamptz, -- paid (or granted) until; set when activated
  gateway            text,        -- the payment gateway, once there is one (null: activated by hand)
  gateway_ref        text,        -- that gateway's subscription id
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- Every change to a subscription, by whom: the reader, an admin's email, the
-- gateway, or the pipeline (an expired period). Append-only.
create table subscription_events (
  id          bigint generated always as identity primary key,
  reader_code text not null references readers (reader_code) on delete cascade,
  event       text not null, -- requested, activated, extended, paused, resumed, cancelled, expired
  actor       text not null,
  detail      jsonb,
  created_at  timestamptz not null default now()
);
create index subscription_events_reader_idx on subscription_events (reader_code, created_at);

-- Paid X lookups from the website (each handle check is billed by X), so they're counted per person.
create table x_handle_checks (
  user_id    uuid not null,
  handle     text not null,
  found      boolean not null,
  checked_at timestamptz not null default now()
);
create index x_handle_checks_user_idx on x_handle_checks (user_id, checked_at);

-- Where a hosted run put each paper: the PDF in object storage, and its links page.
alter table issues add column pdf_object text;
alter table issues add column links_url text;

alter table accounts            enable row level security;
alter table subscriptions       enable row level security;
alter table subscription_events enable row level security;
alter table x_handle_checks     enable row level security;
