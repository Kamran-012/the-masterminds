-- Validate the additive GoRide feature constraints after migration 013.
ALTER TABLE rides VALIDATE CONSTRAINT rides_rating_range;
ALTER TABLE rides VALIDATE CONSTRAINT rides_pickup_lat_range;
ALTER TABLE rides VALIDATE CONSTRAINT rides_pickup_lng_range;
