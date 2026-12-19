-- Both /api/state and /api/locations filter driver_locations by
-- "updated_at > now() - interval '2 minutes'" on every poll.
create index if not exists driver_locations_updated_idx on driver_locations (updated_at);
