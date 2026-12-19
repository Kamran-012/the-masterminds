-- Add stable user references while keeping phone columns for compatibility.
-- Existing rows are backfilled where a matching user exists; unmatched historical
-- records remain valid with a NULL user reference.

ALTER TABLE rides
  ADD COLUMN passenger_id uuid,
  ADD COLUMN driver_id uuid,
  ADD COLUMN accepted_at timestamptz;

ALTER TABLE driver_status
  ADD COLUMN user_id uuid;

ALTER TABLE driver_locations
  ADD COLUMN user_id uuid;

ALTER TABLE driver_applications
  ADD COLUMN user_id uuid;

ALTER TABLE application_events
  ADD COLUMN actor_user_id uuid;

UPDATE rides AS r
SET passenger_id = u.id
FROM users AS u
WHERE r.passenger_phone = u.phone
  AND u.role = 'passenger'
  AND r.passenger_id IS NULL;

UPDATE rides AS r
SET driver_id = u.id
FROM users AS u
WHERE r.driver_phone = u.phone
  AND u.role = 'driver'
  AND r.driver_id IS NULL;

UPDATE driver_status AS ds
SET user_id = u.id
FROM users AS u
WHERE ds.phone = u.phone
  AND u.role = 'driver'
  AND ds.user_id IS NULL;

-- Keep only the newest location row as the driver's current location.
-- Older rows remain intact as historical data with user_id = NULL.
WITH ranked_locations AS (
  SELECT dl.id, u.id AS user_id,
         row_number() OVER (
           PARTITION BY u.id
           ORDER BY dl.updated_at DESC, dl.id
         ) AS position
  FROM driver_locations AS dl
  JOIN users AS u
    ON u.phone = dl.phone
   AND u.role = dl.role
)
UPDATE driver_locations AS dl
SET user_id = ranked_locations.user_id
FROM ranked_locations
WHERE ranked_locations.id = dl.id
  AND ranked_locations.position = 1;

UPDATE driver_applications AS da
SET user_id = u.id
FROM users AS u
WHERE da.phone = u.phone
  AND u.role = 'driver'
  AND da.user_id IS NULL;

ALTER TABLE rides
  ADD CONSTRAINT rides_passenger_id_fkey
    FOREIGN KEY (passenger_id) REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT rides_driver_id_fkey
    FOREIGN KEY (driver_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE driver_status
  ADD CONSTRAINT driver_status_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE driver_locations
  ADD CONSTRAINT driver_locations_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE driver_applications
  ADD CONSTRAINT driver_applications_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE application_events
  ADD CONSTRAINT application_events_actor_user_id_fkey
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX driver_status_user_id_uidx
  ON driver_status(user_id)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX driver_locations_user_id_uidx
  ON driver_locations(user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX rides_passenger_id_created_idx
  ON rides(passenger_id, created_at DESC);

CREATE INDEX rides_driver_id_created_idx
  ON rides(driver_id, created_at DESC);

CREATE INDEX driver_applications_user_id_idx
  ON driver_applications(user_id);

CREATE INDEX application_events_actor_user_idx
  ON application_events(actor_user_id);
