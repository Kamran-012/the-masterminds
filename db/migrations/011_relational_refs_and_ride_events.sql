-- Keep relational user references populated while the API remains phone-compatible.
-- Record every new ride and every ride status transition in the audit table.

CREATE OR REPLACE FUNCTION goride_sync_user_references()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'rides' THEN
    NEW.passenger_id := (
      SELECT id FROM users WHERE phone = NEW.passenger_phone AND role = 'passenger' LIMIT 1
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

DROP TRIGGER IF EXISTS rides_sync_user_references ON rides;
CREATE TRIGGER rides_sync_user_references
BEFORE INSERT OR UPDATE OF passenger_phone, driver_phone, status ON rides
FOR EACH ROW EXECUTE FUNCTION goride_sync_user_references();

DROP TRIGGER IF EXISTS driver_status_sync_user_reference ON driver_status;
CREATE TRIGGER driver_status_sync_user_reference
BEFORE INSERT OR UPDATE OF phone ON driver_status
FOR EACH ROW EXECUTE FUNCTION goride_sync_user_references();

DROP TRIGGER IF EXISTS driver_locations_sync_user_reference ON driver_locations;
CREATE TRIGGER driver_locations_sync_user_reference
BEFORE INSERT OR UPDATE OF phone, role ON driver_locations
FOR EACH ROW EXECUTE FUNCTION goride_sync_user_references();

DROP TRIGGER IF EXISTS driver_applications_sync_user_reference ON driver_applications;
CREATE TRIGGER driver_applications_sync_user_reference
BEFORE INSERT OR UPDATE OF phone ON driver_applications
FOR EACH ROW EXECUTE FUNCTION goride_sync_user_references();

CREATE OR REPLACE FUNCTION goride_record_ride_status_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  event_note text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    event_note := 'Ride created';
  ELSE
    event_note := 'Status changed from ' || OLD.status || ' to ' || NEW.status;
  END IF;

  INSERT INTO ride_events (ride_id, status, note, created_at)
  VALUES (NEW.id, NEW.status, event_note, now());

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rides_record_status_event_insert ON rides;
CREATE TRIGGER rides_record_status_event_insert
AFTER INSERT ON rides
FOR EACH ROW EXECUTE FUNCTION goride_record_ride_status_event();

DROP TRIGGER IF EXISTS rides_record_status_event_update ON rides;
CREATE TRIGGER rides_record_status_event_update
AFTER UPDATE OF status ON rides
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION goride_record_ride_status_event();
