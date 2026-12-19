-- Link application accounts to Neon Managed Auth and enforce ride integrity.
-- Existing users remain unlinked until an administrator verifies ownership.
alter table users
  add column if not exists neon_auth_user_id text;

create unique index if not exists users_neon_auth_user_id_uidx
  on users (neon_auth_user_id)
  where neon_auth_user_id is not null;

create table if not exists ride_declines (
  ride_id text not null references rides(id) on delete cascade,
  driver_phone text not null,
  created_at timestamptz not null default now(),
  primary key (ride_id, driver_phone)
);

create index if not exists ride_declines_driver_idx
  on ride_declines (driver_phone, created_at desc);

do $$
begin
  if exists (
    select 1
      from rides
     where status = 'accepted' and driver_phone is not null
     group by driver_phone
    having count(*) > 1
  ) then
    raise exception 'Cannot add one-active-ride-per-driver guard: duplicate active rides exist. Resolve them before applying this migration.';
  end if;
end
$$;

create unique index if not exists rides_one_active_driver_phone_idx
  on rides (driver_phone)
  where status = 'accepted' and driver_phone is not null;
