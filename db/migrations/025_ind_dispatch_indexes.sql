-- IND dispatch bounding-box lookup and offer-response scoring indexes.
-- The query still applies an exact Haversine radius check in application code.
create index if not exists driver_locations_dispatch_geo_idx
  on driver_locations (lat, lng, updated_at desc)
  where role = 'driver';

create index if not exists ride_offers_driver_response_score_idx
  on ride_offers (driver_phone, status);
