-- Range and value checks for money, coordinates and roles.
-- NOT VALID: new and updated rows are checked straight away, while existing
-- rows are not scanned, so this migration cannot fail on old data. Run
-- "alter table ... validate constraint ..." once the data is confirmed clean.

alter table rides
  add constraint rides_fare_non_negative
    check (fare >= 0) not valid,
  add constraint rides_commission_non_negative
    check (commission is null or commission >= 0) not valid,
  add constraint rides_driver_earning_non_negative
    check (driver_earning is null or driver_earning >= 0) not valid;

alter table driver_locations
  add constraint driver_locations_lat_range
    check (lat between -90 and 90) not valid,
  add constraint driver_locations_lng_range
    check (lng between -180 and 180) not valid,
  add constraint driver_locations_role_check
    check (role in ('passenger', 'driver', 'admin')) not valid;