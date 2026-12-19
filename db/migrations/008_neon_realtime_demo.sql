-- Demo table for verifying Neon Realtime end-to-end.
-- The primary key supplies a stable replica identity. Do not enable RLS:
-- Realtime currently rejects subscriptions to tables with row-level security.
create table if not exists goride_realtime_demo_events (
  id bigserial primary key,
  topic text not null default 'goride-demo',
  message text not null check (char_length(message) between 1 and 180),
  created_at timestamptz not null default now()
);

create index if not exists goride_realtime_demo_events_topic_id_idx
  on goride_realtime_demo_events (topic, id desc);
