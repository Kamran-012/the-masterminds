-- Indexes for lookups the backend will run most often. None of them are unique,
-- so they cannot cause constraint errors in the current accept route.

-- Admin search and status filter on driver applications.
create index if not exists driver_applications_status_idx
  on driver_applications (status);

-- Finding a driver's accepted ride (the "one active ride" check reads this).
-- Partial index: only accepted rides are indexed, which keeps it small.
create index if not exists rides_driver_accepted_idx
  on rides (driver_phone)
  where status = 'accepted';

-- Recent-ride history for passengers, newest first.
create index if not exists rides_passenger_created_idx
  on rides (passenger_phone, created_at desc);