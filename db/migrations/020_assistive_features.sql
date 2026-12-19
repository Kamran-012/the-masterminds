-- Stores for the assistive features: pickup-point aliases, safety monitoring
-- events and fraud signals. Pure-function logic lives in lib/places.js,
-- lib/safety.js and lib/fraud.js; these tables keep what was observed.

create table if not exists place_aliases (
  id         bigserial primary key,
  alias      text not null unique,
  place_name text not null,
  area       text,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  kind       text not null default 'area' check (kind in ('area', 'landmark', 'road', 'airport')),
  created_at timestamptz not null default now(),
  check (char_length(alias) between 2 and 80),
  check (char_length(place_name) between 2 and 80)
);
create index if not exists place_aliases_place_idx on place_aliases (place_name);

create table if not exists safety_events (
  id            bigserial primary key,
  ride_id       text references rides(id) on delete cascade,
  driver_phone  text,
  kind          text not null check (kind in (
                  'no_location_signals', 'location_stale', 'location_jump',
                  'overspeed', 'route_deviation', 'long_stop')),
  severity      text not null check (severity in ('low', 'medium', 'high')),
  detail        jsonb not null default '{}'::jsonb,
  acknowledged  boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists safety_events_ride_idx on safety_events (ride_id, created_at desc);
create index if not exists safety_events_open_idx on safety_events (severity, created_at desc)
  where acknowledged = false;

create table if not exists fraud_signals (
  id             bigserial primary key,
  subject_phone  text not null,
  subject_role   text not null check (subject_role in ('passenger', 'driver')),
  signal         text not null,
  weight         integer not null check (weight between 0 and 100),
  score          integer not null check (score between 0 and 100),
  level          text not null check (level in ('low', 'medium', 'high', 'none')),
  detail         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists fraud_signals_subject_idx on fraud_signals (subject_phone, created_at desc);
create index if not exists fraud_signals_level_idx on fraud_signals (level, created_at desc);

insert into place_aliases (alias, place_name, area, lat, lng, kind) values
  ('biratnagar', 'Biratnagar', 'Biratnagar', 26.4525, 87.2718, 'area'),
  ('birat nagar', 'Biratnagar', 'Biratnagar', 26.4525, 87.2718, 'area'),
  ('brt', 'Biratnagar', 'Biratnagar', 26.4525, 87.2718, 'area'),
  ('itahari', 'Itahari', 'Itahari', 26.6646, 87.2744, 'area'),
  ('dharan', 'Dharan', 'Dharan', 26.8123, 87.2834, 'area'),
  ('biratnagar airport', 'Biratnagar Airport', 'Biratnagar', 26.4815, 87.2639, 'airport'),
  ('airport', 'Biratnagar Airport', 'Biratnagar', 26.4815, 87.2639, 'airport'),
  ('birat medical', 'Birat Medical College', 'Biratnagar', 26.4378, 87.2881, 'landmark'),
  ('college gate', 'Birat Medical College', 'Biratnagar', 26.4378, 87.2881, 'landmark'),
  ('koshi hospital', 'Koshi Hospital', 'Biratnagar', 26.4602, 87.2690, 'landmark'),
  ('main road', 'Main Road', 'Biratnagar', 26.4560, 87.2750, 'road'),
  ('traffic chowk', 'Traffic Chowk', 'Biratnagar', 26.4547, 87.2748, 'landmark'),
  ('city center', 'City Center', 'Itahari', 26.6626, 87.2710, 'landmark'),
  ('bus park', 'Bus Park', 'Itahari', 26.6669, 87.2755, 'landmark')
on conflict (alias) do nothing;
