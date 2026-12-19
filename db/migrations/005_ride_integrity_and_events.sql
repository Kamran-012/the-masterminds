-- Protect ride assignment and retain a durable ride status history.
-- Existing accepted-ride duplicates are reported instead of being deleted.

DO $$
BEGIN
  IF EXISTS (
    SELECT driver_phone
    FROM rides
    WHERE status = 'accepted'
      AND driver_phone IS NOT NULL
    GROUP BY driver_phone
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot add one-active-ride index: a driver has multiple accepted rides. Resolve duplicates first.';
  END IF;

  IF EXISTS (
    SELECT driver_id
    FROM rides
    WHERE status = 'accepted'
      AND driver_id IS NOT NULL
    GROUP BY driver_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot add one-active-ride index: a driver user has multiple accepted rides. Resolve duplicates first.';
  END IF;
END
$$;

CREATE UNIQUE INDEX rides_one_active_driver_phone_idx
  ON rides(driver_phone)
  WHERE status = 'accepted'
    AND driver_phone IS NOT NULL;

CREATE UNIQUE INDEX rides_one_active_driver_id_idx
  ON rides(driver_id)
  WHERE status = 'accepted'
    AND driver_id IS NOT NULL;

CREATE INDEX rides_status_created_idx
  ON rides(status, created_at DESC);

ALTER TABLE rides
  ADD CONSTRAINT rides_commission_not_above_fare
    CHECK (commission IS NULL OR commission <= fare) NOT VALID,
  ADD CONSTRAINT rides_payout_equals_fare
    CHECK (
      (commission IS NULL AND driver_earning IS NULL)
      OR (
        commission IS NOT NULL
        AND driver_earning IS NOT NULL
        AND commission + driver_earning = fare
      )
    ) NOT VALID,
  ADD CONSTRAINT rides_completed_has_settlement
    CHECK (
      status <> 'completed'
      OR (
        completed_at IS NOT NULL
        AND commission IS NOT NULL
        AND driver_earning IS NOT NULL
      )
    ) NOT VALID;

CREATE TABLE ride_events (
  id bigserial PRIMARY KEY,
  ride_id text NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  status text NOT NULL
    CHECK (status IN ('searching', 'accepted', 'declined', 'completed', 'cancelled')),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ride_events_ride_created_idx
  ON ride_events(ride_id, created_at DESC);

CREATE INDEX ride_events_actor_created_idx
  ON ride_events(actor_user_id, created_at DESC);

-- Preserve the state of rides that existed before event tracking was introduced.
INSERT INTO ride_events (ride_id, status, note, created_at)
SELECT id, status, 'Initial state captured during ride-event migration', created_at
FROM rides;
