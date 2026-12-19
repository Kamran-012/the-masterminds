-- Keep updated_at consistent even when callers omit it.
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER TABLE rides
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

DROP TRIGGER IF EXISTS rides_set_updated_at ON rides;
CREATE TRIGGER rides_set_updated_at
BEFORE UPDATE ON rides
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS driver_applications_set_updated_at ON driver_applications;
CREATE TRIGGER driver_applications_set_updated_at
BEFORE UPDATE ON driver_applications
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS driver_status_set_updated_at ON driver_status;
CREATE TRIGGER driver_status_set_updated_at
BEFORE UPDATE ON driver_status
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS driver_locations_set_updated_at ON driver_locations;
CREATE TRIGGER driver_locations_set_updated_at
BEFORE UPDATE ON driver_locations
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

-- Revocation is additive: existing sessions remain valid until expiry.
ALTER TABLE sessions
  ADD COLUMN revoked_at timestamptz;

CREATE INDEX sessions_user_id_idx
  ON sessions(user_id);

CREATE INDEX sessions_active_user_expiry_idx
  ON sessions(user_id, expires_at)
  WHERE revoked_at IS NULL;
