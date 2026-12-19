-- Track automatic dispatch rounds so the search radius expands after each offer batch.
alter table rides
  add column if not exists dispatch_round integer not null default 0;
