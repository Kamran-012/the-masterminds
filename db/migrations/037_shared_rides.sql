-- Shared rides: two riders going the same way share one auto or car, each paying less.
-- The first rider's ride leads; a rider who joins it points to it with share_lead and is
-- picked up by the same driver. solo_fare keeps each rider's own fare so it can be restored
-- if the other rider cancels. women_only rides pair only with other women_only rides and
-- ask for a female driver.
alter table rides
  add column if not exists share_ride boolean not null default false,
  add column if not exists women_only boolean not null default false,
  add column if not exists share_lead text references rides(id) on delete set null,
  add column if not exists solo_fare integer;

alter table rides drop constraint if exists rides_share_lead_not_self;
alter table rides add constraint rides_share_lead_not_self
  check (share_lead is null or share_lead <> id);

alter table rides drop constraint if exists rides_women_only_needs_share;
alter table rides add constraint rides_women_only_needs_share
  check (not women_only or share_ride);

create index if not exists rides_share_lead_idx on rides (share_lead) where share_lead is not null;
create index if not exists rides_open_shared_idx on rides (vehicle, created_at)
  where status = 'searching' and share_ride and share_lead is null;

-- A driver still has one trip at a time; a rider who joined a shared ride rides along on it.
drop index if exists rides_one_active_driver_phone_idx;
create unique index rides_one_active_driver_phone_idx
  on rides (driver_phone)
  where status in ('accepted', 'arrived', 'in_progress') and driver_phone is not null and share_lead is null;

drop index if exists rides_one_active_driver_id_idx;
create unique index rides_one_active_driver_id_idx
  on rides (driver_id)
  where status in ('accepted', 'arrived', 'in_progress') and driver_id is not null and share_lead is null;
