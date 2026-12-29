-- Provider-observed presence samples. Not token issuance, not exact join/leave times.
CREATE TABLE media_presence (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  first_observed_at timestamptz NOT NULL,
  last_observed_at timestamptz NOT NULL,
  observation_count integer NOT NULL CHECK (observation_count>0),
  PRIMARY KEY (organization_id,room_id,employee_id),
  FOREIGN KEY(organization_id,room_id,employee_id) REFERENCES participants(organization_id,room_id,employee_id),
  CHECK(last_observed_at>=first_observed_at)
);
CREATE INDEX audit_media_started_room_idx ON audit_events(organization_id,room_id) WHERE action='room.media_started';
