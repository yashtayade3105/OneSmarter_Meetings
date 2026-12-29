CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organizations(id),
  actor_employee_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('room.reserved','room.employee_admitted','room.end_requested','identity.email_redeemed','identity.session_revoked','directory.employee_disabled')),
  target_id text NOT NULL CHECK (target_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  room_id text,
  CHECK ((action LIKE 'room.%' AND room_id IS NOT NULL) OR (action NOT LIKE 'room.%' AND room_id IS NULL)),
  FOREIGN KEY (organization_id, room_id) REFERENCES rooms(organization_id,room_id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, actor_employee_id) REFERENCES employees(organization_id,employee_id)
);
CREATE INDEX audit_org_time_idx ON audit_events (organization_id, created_at DESC);

-- An independent relational guard for the immutable seat-one host identity.
CREATE FUNCTION validate_room_host_seat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seat_no = 1 AND NOT EXISTS (
    SELECT 1 FROM rooms WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id AND host_id=NEW.employee_id
  ) THEN
    RAISE EXCEPTION 'host seat does not match room owner' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER participant_host_seat_guard
  BEFORE INSERT OR UPDATE ON participants
  FOR EACH ROW EXECUTE FUNCTION validate_room_host_seat();

CREATE FUNCTION enforce_room_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.organization_id <> OLD.organization_id OR NEW.room_id <> OLD.room_id OR
     NEW.host_id <> OLD.host_id OR NEW.slot_no <> OLD.slot_no THEN
    RAISE EXCEPTION 'room identity and reserved slot are immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status='starting' AND NEW.status IN ('active','ending')) OR
    (OLD.status='active' AND NEW.status='ending') OR
    (OLD.status='ending' AND NEW.status='ended')
  ) THEN
    RAISE EXCEPTION 'invalid room lifecycle transition' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER rooms_transition_guard
  BEFORE UPDATE ON rooms FOR EACH ROW EXECUTE FUNCTION enforce_room_transition();
