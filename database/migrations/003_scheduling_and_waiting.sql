CREATE TABLE meeting_series (
  organization_id text NOT NULL REFERENCES organizations(id),
  series_id text NOT NULL CHECK (series_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  host_id text NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 100),
  first_local_start text NOT NULL,
  duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 5 AND 480),
  frequency text NOT NULL CHECK (frequency IN ('once','daily','weekly')),
  repeat_interval smallint NOT NULL CHECK (repeat_interval BETWEEN 1 AND 4),
  occurrence_count smallint NOT NULL CHECK (occurrence_count BETWEEN 1 AND 30),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,series_id),
  FOREIGN KEY (organization_id,host_id) REFERENCES employees(organization_id,employee_id)
);
CREATE TABLE meeting_occurrences (
  organization_id text NOT NULL,
  occurrence_id text NOT NULL CHECK (occurrence_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  series_id text NOT NULL,
  occurrence_no smallint NOT NULL CHECK (occurrence_no BETWEEN 1 AND 30),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  status text NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','cancelled')),
  live_room_id text,
  PRIMARY KEY (organization_id,occurrence_id),
  UNIQUE (organization_id,series_id,occurrence_no),
  UNIQUE (organization_id,live_room_id),
  FOREIGN KEY (organization_id,series_id) REFERENCES meeting_series(organization_id,series_id),
  FOREIGN KEY (organization_id,live_room_id) REFERENCES rooms(organization_id,room_id)
);
CREATE INDEX occurrences_time_idx ON meeting_occurrences(organization_id,starts_at,ends_at) WHERE status='scheduled';

CREATE TABLE meeting_invitations (
  organization_id text NOT NULL,
  occurrence_id text NOT NULL,
  employee_id text NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(organization_id,occurrence_id,employee_id),
  FOREIGN KEY (organization_id,occurrence_id) REFERENCES meeting_occurrences(organization_id,occurrence_id),
  FOREIGN KEY (organization_id,employee_id) REFERENCES employees(organization_id,employee_id)
);
CREATE TABLE waiting_requests (
  organization_id text NOT NULL,
  occurrence_id text NOT NULL,
  employee_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','admitted','rejected')),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz,
  PRIMARY KEY(organization_id,occurrence_id,employee_id),
  FOREIGN KEY(organization_id,occurrence_id,employee_id) REFERENCES meeting_invitations(organization_id,occurrence_id,employee_id),
  CHECK ((status='pending' AND decided_at IS NULL) OR (status<>'pending' AND decided_at IS NOT NULL))
);
ALTER TABLE audit_events DROP CONSTRAINT audit_events_action_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_action_check CHECK (action IN (
  'room.reserved','room.employee_admitted','room.end_requested','identity.email_redeemed','identity.session_revoked','directory.employee_disabled',
  'schedule.created','schedule.cancelled','schedule.invited','schedule.join_requested','schedule.join_rejected','schedule.join_admitted','schedule.room_reserved'
));
