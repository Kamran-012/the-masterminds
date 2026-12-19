-- Persist the features that were added to the GoRide feature branch.
ALTER TABLE driver_applications
  ADD COLUMN IF NOT EXISTS subscription_plan text NOT NULL DEFAULT 'demo_free';

ALTER TABLE rides
  ADD COLUMN IF NOT EXISTS requested_female_driver boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pickup_lat double precision,
  ADD COLUMN IF NOT EXISTS pickup_lng double precision,
  ADD COLUMN IF NOT EXISTS chat jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS rating integer;

ALTER TABLE rides
  ADD CONSTRAINT rides_rating_range
    CHECK (rating IS NULL OR rating BETWEEN 1 AND 5) NOT VALID,
  ADD CONSTRAINT rides_pickup_lat_range
    CHECK (pickup_lat IS NULL OR pickup_lat BETWEEN -90 AND 90) NOT VALID,
  ADD CONSTRAINT rides_pickup_lng_range
    CHECK (pickup_lng IS NULL OR pickup_lng BETWEEN -180 AND 180) NOT VALID;
