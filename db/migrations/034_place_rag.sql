-- Place AI retrieval (docs/PLACE_AI.md): Biratnagar place records with trigram
-- and vector search, plus pickup points learned from finished trips.
-- Additive only. pgvector is optional: without it the embedding columns are
-- skipped and retrieval uses trigram search alone.

create extension if not exists pg_trgm;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'vector') then
    create extension if not exists vector;
  end if;
end $$;

create table if not exists place_records (
  id            text primary key,          -- osm:n123, osm:w456, curated:traffic-chowk
  name          text not null,
  name_ne       text,
  booking_name  text not null,
  category      text not null,
  ward          smallint check (ward between 1 and 40),
  area          text,
  lat           double precision not null check (lat between 26.0 and 27.5),
  lng           double precision not null check (lng between 86.5 and 88.3),
  near_landmark text,
  variants      text[] not null default '{}',   -- every spelling: roman, Devanagari, Maithili
  search_text   text not null,                  -- phonetic keys of all variants, space separated
  prior         real not null default 0.3,
  source        text not null check (source in ('osm', 'curated', 'osm+curated')),
  approx        boolean not null default false,
  data_version  text,
  updated_at    timestamptz not null default now()
);

create index if not exists place_records_search_trgm
  on place_records using gin (search_text gin_trgm_ops);

create table if not exists place_learned (
  id               bigserial primary key,
  ride_id          text unique references rides (id) on delete set null,
  phrase           text not null check (length(phrase) between 1 and 300),
  search_text      text not null,
  lat              double precision not null check (lat between 26.0 and 27.5),
  lng              double precision not null check (lng between 86.5 and 88.3),
  booked_record_id text,
  source           text not null default 'trip' check (source in ('trip', 'manual')),
  created_at       timestamptz not null default now()
);

create index if not exists place_learned_search_trgm
  on place_learned using gin (search_text gin_trgm_ops);
create index if not exists place_learned_recent
  on place_learned (created_at desc);

do $$
begin
  if exists (select 1 from pg_extension where extname = 'vector') then
    execute 'alter table place_records add column if not exists embedding vector(256)';
    execute 'alter table place_learned add column if not exists embedding vector(256)';
    execute 'create index if not exists place_records_embedding_hnsw on place_records using hnsw (embedding vector_cosine_ops)';
    execute 'create index if not exists place_learned_embedding_hnsw on place_learned using hnsw (embedding vector_cosine_ops)';
  end if;
end $$;

-- The rider's own words for the pickup, and where the driver actually started the trip.
alter table rides
  add column if not exists pickup_phrase text,
  add column if not exists actual_pickup_lat double precision,
  add column if not exists actual_pickup_lng double precision;
