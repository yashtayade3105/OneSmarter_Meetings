CREATE TABLE organizations (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  email_login_enabled boolean NOT NULL DEFAULT false
);

CREATE TABLE employees (
  organization_id text NOT NULL REFERENCES organizations(id),
  employee_id text NOT NULL CHECK (employee_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(btrim(email))),
  role text NOT NULL CHECK (role IN ('employee','host','admin')),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (organization_id, employee_id),
  UNIQUE (organization_id, email)
);

CREATE TABLE sessions (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  organization_id text NOT NULL,
  employee_id text NOT NULL,
  assurance text NOT NULL CHECK (assurance IN ('email','mfa')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz,
  FOREIGN KEY (organization_id, employee_id) REFERENCES employees(organization_id, employee_id)
);
CREATE INDEX sessions_employee_idx ON sessions (organization_id, employee_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE email_login_challenges (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  organization_id text NOT NULL,
  employee_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  consumed_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (organization_id, employee_id) REFERENCES employees(organization_id, employee_id)
);
CREATE INDEX email_challenges_employee_idx ON email_login_challenges (organization_id, employee_id, created_at DESC);
CREATE UNIQUE INDEX email_challenges_outstanding_idx
  ON email_login_challenges (organization_id, employee_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE rooms (
  organization_id text NOT NULL REFERENCES organizations(id),
  room_id text NOT NULL CHECK (room_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  host_id text NOT NULL,
  slot_no smallint NOT NULL CHECK (slot_no BETWEEN 1 AND 2),
  status text NOT NULL CHECK (status IN ('starting','active','ending','ended')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, room_id),
  FOREIGN KEY (organization_id, host_id) REFERENCES employees(organization_id, employee_id)
);
CREATE UNIQUE INDEX rooms_occupied_slot_idx ON rooms (organization_id, slot_no) WHERE status IN ('starting','active','ending');

CREATE TABLE participants (
  organization_id text NOT NULL,
  room_id text NOT NULL,
  employee_id text NOT NULL,
  seat_no smallint NOT NULL CHECK (seat_no BETWEEN 1 AND 13),
  role text NOT NULL CHECK (role IN ('host','employee')),
  admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, room_id, employee_id),
  UNIQUE (organization_id, room_id, seat_no),
  CHECK ((seat_no = 1 AND role = 'host') OR (seat_no BETWEEN 2 AND 13 AND role = 'employee')),
  FOREIGN KEY (organization_id, room_id) REFERENCES rooms(organization_id, room_id),
  FOREIGN KEY (organization_id, employee_id) REFERENCES employees(organization_id, employee_id)
);
