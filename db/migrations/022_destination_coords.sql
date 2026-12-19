-- Persist destination coordinates captured from the interactive map.
ALTER TABLE rides
  ADD COLUMN IF NOT EXISTS destination_lat double precision,
  ADD COLUMN IF NOT EXISTS destination_lng double precision;

ALTER TABLE rides
  ADD CONSTRAINT rides_destination_lat_range
    CHECK (destination_lat IS NULL OR destination_lat BETWEEN -90 AND 90) NOT VALID,
  ADD CONSTRAINT rides_destination_lng_range
    CHECK (destination_lng IS NULL OR destination_lng BETWEEN -180 AND 180) NOT VALID;

ALTER TABLE rides VALIDATE CONSTRAINT rides_destination_lat_range;
ALTER TABLE rides VALIDATE CONSTRAINT rides_destination_lng_range;