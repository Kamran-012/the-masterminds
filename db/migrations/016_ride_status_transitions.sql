-- Reject out-of-order ride status changes at the database layer.
-- The API already updates rides conditionally on the previous status; this trigger
-- makes the same rule hold for every writer, including migrations and manual fixes.

create or replace function rides_enforce_status_transition()
returns trigger
language plpgsql
as $$
begin
  -- Rewriting the current status (or touching other columns) stays allowed.
  if new.status = old.status then
    return new;
  end if;

  if (old.status = 'searching'  and new.status in ('accepted', 'cancelled', 'declined'))
  or (old.status = 'accepted'   and new.status in ('arrived', 'cancelled', 'declined'))
  or (old.status = 'arrived'    and new.status in ('in_progress', 'cancelled'))
  or (old.status = 'in_progress' and new.status in ('completed', 'cancelled')) then
    return new;
  end if;

  raise exception 'Invalid ride status transition: % -> %', old.status, new.status
    using errcode = 'check_violation';
end;
$$;

drop trigger if exists rides_status_transition_guard on rides;
create trigger rides_status_transition_guard
  before update of status on rides
  for each row
  execute function rides_enforce_status_transition();
