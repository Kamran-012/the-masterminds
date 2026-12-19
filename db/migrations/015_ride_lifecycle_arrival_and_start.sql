-- Add explicit driver arrival and trip-start stages to the ride lifecycle.
-- Persist timestamps and extend the one-active-ride invariant to every active stage.

ALTER TABLE rides
  ADD COLUMN IF NOT EXISTS arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz;

ALTER TABLE rides DROP CONSTRAINT rides_status_check;
ALTER TABLE rides
  ADD CONSTRAINT rides_status_check
  CHECK (status IN ('searching', 'accepted', 'arrived', 'in_progress', 'declined', 'completed', 'cancelled'))
  NOT VALID;
ALTER TABLE rides VALIDATE CONSTRAINT rides_status_check;

ALTER TABLE ride_events DROP CONSTRAINT ride_events_status_check;
ALTER TABLE ride_events
  ADD CONSTRAINT ride_events_status_check
  CHECK (status IN ('searching', 'accepted', 'arrived', 'in_progress', 'declined', 'completed', 'cancelled'))
  NOT VALID;
ALTER TABLE ride_events VALIDATE CONSTRAINT ride_events_status_check;

ALTER TABLE rides
  ADD CONSTRAINT rides_arrival_requires_acceptance
    CHECK (arrived_at IS NULL OR accepted_at IS NOT NULL) NOT VALID,
  ADD CONSTRAINT rides_start_requires_arrival
    CHECK (started_at IS NULL OR arrived_at IS NOT NULL) NOT VALID,
  ADD CONSTRAINT rides_active_status_requires_timestamps
    CHECK (
      (status NOT IN ('arrived', 'in_progress') OR arrived_at IS NOT NULL)
      AND (status <> 'in_progress' OR started_at IS NOT NULL)
    ) NOT VALID;

ALTER TABLE rides VALIDATE CONSTRAINT rides_arrival_requires_acceptance;
ALTER TABLE rides VALIDATE CONSTRAINT rides_start_requires_arrival;
ALTER TABLE rides VALIDATE CONSTRAINT rides_active_status_requires_timestamps;

DROP INDEX IF EXISTS rides_one_active_driver_phone_idx;
CREATE UNIQUE INDEX rides_one_active_driver_phone_idx
  ON rides (driver_phone)
  WHERE status IN ('accepted', 'arrived', 'in_progress') AND driver_phone IS NOT NULL;

DROP INDEX IF EXISTS rides_one_active_driver_id_idx;
CREATE UNIQUE INDEX rides_one_active_driver_id_idx
  ON rides (driver_id)
  WHERE status IN ('accepted', 'arrived', 'in_progress') AND driver_id IS NOT NULL;

DROP INDEX IF EXISTS rides_driver_accepted_idx;
CREATE INDEX rides_driver_accepted_idx
  ON rides (driver_phone)
  WHERE status IN ('accepted', 'arrived', 'in_progress');
