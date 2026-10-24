-- Reader feedback on each paper (user decision, 2026-10-24: the pilot is for
-- learning what testers think). One rating and an optional comment per reader
-- per paper; sending it again replaces it. It comes from the paper itself (the
-- links page its QR codes open, keyed by that page's unguessable name) or from
-- the reader's account page. The operator reads it on the admin page.

create table feedback (
  reader_code  text not null,
  edition_date date not null,
  rating       smallint not null check (rating between 1 and 5),
  comment      text check (char_length(comment) <= 2000),
  source       text not null check (source in ('paper', 'account')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (reader_code, edition_date),
  foreign key (reader_code, edition_date) references issues (reader_code, edition_date) on delete cascade
);
create index feedback_updated_idx on feedback (updated_at desc);

alter table feedback enable row level security;
