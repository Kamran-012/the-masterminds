-- Append-only audit trail for administrator actions. Application review already
-- writes application_events; this table records who changed what, with the before
-- and after state, and refuses edits and deletes.

create table if not exists admin_action_log (
  id            bigserial primary key,
  actor_user_id uuid references users(id) on delete set null,
  actor_label   text not null default 'Admin',
  action        text not null check (char_length(action) between 3 and 80),
  target_table  text,
  target_id     text,
  before_state  jsonb,
  after_state   jsonb,
  created_at    timestamptz not null default now()
);

create index if not exists admin_action_log_created_idx
  on admin_action_log (created_at desc);
create index if not exists admin_action_log_target_idx
  on admin_action_log (target_table, target_id, created_at desc);

create or replace function admin_action_log_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'admin_action_log is append-only; record a new entry instead'
    using errcode = 'check_violation';
end;
$$;

drop trigger if exists admin_action_log_no_update on admin_action_log;
create trigger admin_action_log_no_update
  before update or delete on admin_action_log
  for each row
  execute function admin_action_log_append_only();
