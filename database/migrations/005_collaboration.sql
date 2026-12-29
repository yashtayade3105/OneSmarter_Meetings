-- Collaboration is room-scoped, ephemeral control-plane data, not SFU recording.
CREATE TABLE meeting_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  body text NOT NULL CHECK(length(body) BETWEEN 1 AND 500 AND octet_length(body)<=1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(organization_id,room_id,employee_id)
    REFERENCES participants(organization_id,room_id,employee_id) ON DELETE CASCADE
);
CREATE INDEX meeting_messages_room_idx ON meeting_messages(organization_id,room_id,id);

CREATE TABLE meeting_hands (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  raised boolean NOT NULL,
  PRIMARY KEY(organization_id,room_id,employee_id),
  FOREIGN KEY(organization_id,room_id,employee_id)
    REFERENCES participants(organization_id,room_id,employee_id) ON DELETE CASCADE
);

CREATE TABLE meeting_reactions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  emoji text NOT NULL CHECK(emoji IN ('👍','👏','❤️','🎉','😂','😮')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(organization_id,room_id,employee_id)
    REFERENCES participants(organization_id,room_id,employee_id) ON DELETE CASCADE
);
CREATE INDEX meeting_reactions_room_idx ON meeting_reactions(organization_id,room_id,id DESC);
CREATE INDEX meeting_reactions_expiry_idx ON meeting_reactions(organization_id,room_id,created_at);

-- Fixed-window counters bound write rates regardless of session count or API replicas.
CREATE TABLE meeting_collaboration_rates (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  action text NOT NULL CHECK(action IN ('message','hand','reaction','recording')),
  window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  count smallint NOT NULL CHECK(count BETWEEN 1 AND 100),
  PRIMARY KEY(organization_id,room_id,employee_id,action),
  FOREIGN KEY(organization_id,room_id,employee_id)
    REFERENCES participants(organization_id,room_id,employee_id) ON DELETE CASCADE
);

-- A recording policy indicates consent for a possible local capture; it neither
-- starts a recorder nor proves that media has stopped or was ever recorded.
CREATE TABLE meeting_recording_policy (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  request_id uuid NOT NULL UNIQUE,
  state text NOT NULL CHECK(state IN ('requested','recording')),
  PRIMARY KEY(organization_id,room_id),
  FOREIGN KEY(organization_id,room_id) REFERENCES rooms(organization_id,room_id) ON DELETE CASCADE
);
CREATE TABLE meeting_recording_consents (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  session_digest text NOT NULL REFERENCES sessions(token_digest) ON DELETE CASCADE,
  PRIMARY KEY(organization_id,room_id,employee_id),
  FOREIGN KEY(organization_id,room_id) REFERENCES meeting_recording_policy(organization_id,room_id) ON DELETE CASCADE,
  FOREIGN KEY(organization_id,room_id,employee_id)
    REFERENCES participants(organization_id,room_id,employee_id) ON DELETE CASCADE
);
CREATE INDEX meeting_recording_consent_session_idx ON meeting_recording_consents(session_digest);

-- Freeze new seat admissions during any pending/active recording consent
-- generation. A host must stop/cancel the policy before admitting a newcomer.
-- Acquiring the same org lock here also protects other DB writers of new seats
-- from racing a service-level recording request.
CREATE FUNCTION block_seat_during_recording_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM organizations WHERE id=NEW.organization_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM meeting_recording_policy p
             WHERE p.organization_id=NEW.organization_id AND p.room_id=NEW.room_id) THEN
    RAISE EXCEPTION 'new seats cannot be admitted during a recording policy' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER meeting_recording_admission_guard
  BEFORE INSERT ON participants FOR EACH ROW EXECUTE FUNCTION block_seat_during_recording_policy();

-- All participant changes follow the existing organization lock. Any actual
-- roster mutation invalidates consent in the same database transaction.
CREATE FUNCTION invalidate_recording_for_seat_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM meeting_recording_policy WHERE organization_id=OLD.organization_id AND room_id=OLD.room_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    DELETE FROM meeting_recording_policy WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER meeting_recording_roster_guard
  AFTER INSERT OR DELETE OR UPDATE ON participants
  FOR EACH ROW EXECUTE FUNCTION invalidate_recording_for_seat_change();

-- Explicit logout/revoke invalidates any active request associated with that
-- consent. Expiration is also checked before snapshot/start in the service.
CREATE FUNCTION invalidate_recording_for_session_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    DELETE FROM meeting_recording_policy p WHERE EXISTS (
      SELECT 1 FROM meeting_recording_consents c
      WHERE c.organization_id=p.organization_id AND c.room_id=p.room_id AND c.session_digest=NEW.token_digest
    );
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER meeting_recording_session_guard AFTER UPDATE OF revoked_at ON sessions
  FOR EACH ROW EXECUTE FUNCTION invalidate_recording_for_session_revoke();

CREATE FUNCTION invalidate_recording_for_employee_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active IS DISTINCT FROM OLD.active OR NEW.role IS DISTINCT FROM OLD.role THEN
    DELETE FROM meeting_recording_policy p WHERE p.organization_id=OLD.organization_id AND EXISTS (
      SELECT 1 FROM participants m
      WHERE m.organization_id=p.organization_id AND m.room_id=p.room_id AND m.employee_id=OLD.employee_id
    );
    IF NOT NEW.active THEN
      DELETE FROM meeting_hands WHERE organization_id=OLD.organization_id AND employee_id=OLD.employee_id;
      DELETE FROM meeting_reactions WHERE organization_id=OLD.organization_id AND employee_id=OLD.employee_id;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER meeting_recording_employee_guard AFTER UPDATE OF active,role ON employees
  FOR EACH ROW EXECUTE FUNCTION invalidate_recording_for_employee_change();

-- Transitional/ended rooms are not readable through this service. Erase
-- ephemeral collaboration data while retaining security-only audit metadata.
CREATE FUNCTION cleanup_ended_meeting_collaboration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> NEW.status AND NEW.status IN ('ending','ended') THEN
    DELETE FROM meeting_recording_policy WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
    DELETE FROM meeting_messages WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
    DELETE FROM meeting_hands WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
    DELETE FROM meeting_reactions WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
    DELETE FROM meeting_collaboration_rates WHERE organization_id=NEW.organization_id AND room_id=NEW.room_id;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER meeting_collaboration_end_cleanup AFTER UPDATE OF status ON rooms
  FOR EACH ROW EXECUTE FUNCTION cleanup_ended_meeting_collaboration();

ALTER TABLE audit_events DROP CONSTRAINT audit_events_action_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_action_check CHECK (action IN (
  'room.reserved','room.employee_admitted','room.end_requested','identity.email_redeemed','identity.session_revoked','directory.employee_disabled',
  'schedule.created','schedule.cancelled','schedule.invited','schedule.join_requested','schedule.join_rejected','schedule.join_admitted','schedule.room_reserved',
  'room.media_started','room.media_ended','room.microphone_muted',
  'room.recording_policy_requested','room.recording_consent_granted','room.recording_consent_withdrawn',
  'room.recording_policy_started','room.recording_policy_stopped'
));
