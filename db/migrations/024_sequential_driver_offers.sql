-- Sequential driver offers for automatic GIPM dispatch.
create table if not exists ride_offers (
  id bigserial primary key,
  ride_id text not null references rides(id) on delete cascade,
  driver_phone text not null,
  status text not null default 'offered'
    check (status in ('offered', 'accepted', 'declined', 'expired', 'cancelled')),
  offered_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  unique (ride_id, driver_phone)
);
create index if not exists ride_offers_driver_active_idx
  on ride_offers (driver_phone, expires_at) where status = 'offered';
create index if not exists ride_offers_ride_status_idx
  on ride_offers (ride_id, status, expires_at);
