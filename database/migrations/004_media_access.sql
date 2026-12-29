-- Last control-plane session which authorized a media identity. No JWTs or raw sessions are stored.
CREATE TABLE media_access (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  session_digest text NOT NULL REFERENCES sessions(token_digest),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(organization_id,room_id,employee_id),
  FOREIGN KEY(organization_id,room_id,employee_id) REFERENCES participants(organization_id,room_id,employee_id)
);
CREATE INDEX media_access_session_idx ON media_access(session_digest);
ALTER TABLE audit_events DROP CONSTRAINT audit_events_action_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_action_check CHECK (action IN (
  'room.reserved','room.employee_admitted','room.end_requested','identity.email_redeemed','identity.session_revoked','directory.employee_disabled',
  'schedule.created','schedule.cancelled','schedule.invited','schedule.join_requested','schedule.join_rejected','schedule.join_admitted','schedule.room_reserved',
  'room.media_started','room.media_ended'
));
