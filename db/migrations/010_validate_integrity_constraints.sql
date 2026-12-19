-- Validate staged integrity checks after the pre-upgrade data audit.
-- NOT VALID protected new writes immediately; validation proves existing rows comply.
ALTER TABLE rides VALIDATE CONSTRAINT rides_fare_non_negative;
ALTER TABLE rides VALIDATE CONSTRAINT rides_commission_non_negative;
ALTER TABLE rides VALIDATE CONSTRAINT rides_driver_earning_non_negative;
ALTER TABLE rides VALIDATE CONSTRAINT rides_commission_not_above_fare;
ALTER TABLE rides VALIDATE CONSTRAINT rides_payout_equals_fare;
ALTER TABLE rides VALIDATE CONSTRAINT rides_completed_has_settlement;
ALTER TABLE driver_locations VALIDATE CONSTRAINT driver_locations_lat_range;
ALTER TABLE driver_locations VALIDATE CONSTRAINT driver_locations_lng_range;
ALTER TABLE driver_locations VALIDATE CONSTRAINT driver_locations_role_check;
