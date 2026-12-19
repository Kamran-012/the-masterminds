-- Any verified account can book a ride, so record the booker's user id even
-- when that account is a driver or admin. A phone can belong to several
-- accounts (unique per role); prefer the passenger account when one exists.

CREATE OR REPLACE FUNCTION goride_sync_user_references()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'rides' THEN
    NEW.passenger_id := (
      SELECT id FROM users WHERE phone = NEW.passenger_phone
       ORDER BY (role = 'passenger') DESC LIMIT 1
    );
    NEW.driver_id := (
      SELECT id FROM users WHERE phone = NEW.driver_phone AND role = 'driver' LIMIT 1
    );
    IF NEW.status = 'accepted'
       AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status)
       AND NEW.accepted_at IS NULL THEN
      NEW.accepted_at := now();
    END IF;
  ELSIF TG_TABLE_NAME = 'driver_locations' THEN
    NEW.user_id := (
      SELECT id FROM users WHERE phone = NEW.phone AND role = NEW.role LIMIT 1
    );
  ELSE
    NEW.user_id := (
      SELECT id FROM users WHERE phone = NEW.phone AND role = 'driver' LIMIT 1
    );
  END IF;
  RETURN NEW;
END;
$$;
