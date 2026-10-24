-- Interests worked out from a reader's X (only for readers who typed none),
-- stored so the reader can see them on their account page and replace them with
-- their own (user decision, 2026-10-24).
alter table readers add column derived_interests text[];
alter table readers add column derived_at timestamptz;
