-- Direction of travel for driver matching (lib/matching.js). Set from the last two
-- location updates when the driver has moved at least ~20 m; null until then.
alter table driver_locations
  add column if not exists heading_deg real;

alter table driver_locations drop constraint if exists driver_locations_heading_range;
alter table driver_locations add constraint driver_locations_heading_range
  check (heading_deg is null or (heading_deg >= 0 and heading_deg <= 360));
