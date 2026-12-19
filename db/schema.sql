-- GoRide baseline schema. Idempotent: safe to run on every server start.
-- Never change an existing table or index here: databases already in use keep
-- their old shape. Add db/migrations/NNN_description.sql instead (applied once,
-- in filename order).

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  phone         text not null,
  role          text not null check (role in ('passenger', 'driver', 'admin')),
  password_hash text not null,
  created_at    timestamptz not null default now(),
  unique (phone, role)
);

create table if not exists sessions (
  token      text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists driver_applications (
  id             text primary key,
  phone          text not null unique,
  name           text not null,
  license        text not null default '',
  vehicle        text not null default 'Bike',
  vehicle_number text not null default '',
  vehicle_model  text not null default '',
  vehicle_color  text not null default '',
  qr_image       text not null default '',
  status         text not null default 'pending'
                 check (status in ('pending', 'under_review', 'action_required', 'approved', 'rejected', 'suspended')),
  admin_note     text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists application_events (
  id             bigserial primary key,
  application_id text not null references driver_applications(id) on delete cascade,
  status         text not null,
  note           text not null default '',
  actor          text not null default 'System',
  created_at     timestamptz not null default now()
);

create table if not exists rides (
  id               text primary key,
  passenger_phone  text,
  pickup           text not null,
  destination      text not null,
  vehicle          text not null,
  payment          text not null,
  fare             integer not null,
  status           text not null default 'searching'
                   check (status in ('searching', 'accepted', 'declined', 'completed', 'cancelled')),
  driver_phone     text,
  commission       integer,
  driver_earning   integer,
  created_at       timestamptz not null default now(),
  completed_at     timestamptz
);

create table if not exists driver_status (
  phone      text primary key,
  online     boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists driver_locations (
  id         text primary key,
  name       text not null,
  phone      text not null,
  role       text not null,
  lat        double precision not null,
  lng        double precision not null,
  updated_at timestamptz not null default now()
);

create index if not exists rides_status_idx on rides (status);
create index if not exists rides_passenger_idx on rides (passenger_phone);
create index if not exists rides_driver_idx on rides (driver_phone);
create index if not exists application_events_app_idx on application_events (application_id);
create index if not exists sessions_expiry_idx on sessions (expires_at);
