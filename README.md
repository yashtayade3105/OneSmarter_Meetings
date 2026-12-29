# OneSmarter Connect — foundation 0.2

**SILVERLINE** | Architecture, domain, PostgreSQL control-plane storage, and identity foundation. **Not a deployable meeting application.**

Target: two active/starting/ending rooms, one host + 12 employees per room (26 total). Database admission limits are tested; real media capacity is not yet measured.

## Development verification

Node.js 24, non-root development environment, supported embedded PostgreSQL binary and adequate local disk. No company database is contacted by the test suite. PostgreSQL 17.12 was verified in a temporary Linux x64 environment.

```sh
npm ci --ignore-scripts
npm run check
```

The test harness uses the pinned PostgreSQL binary distribution locally, creates a temporary cluster with a random credential, binds only to loopback TCP, and stops and removes it. On Windows, verify platform compatibility separately; do not expose the test server. Package installation scripts remain disabled. The runtime driver is pg; embedded PostgreSQL is development-only and not the production database.

## Phase 2 scope

- Checksum-versioned PostgreSQL migrations, database constraints, scoped relationships and transactional organization locks.
- Database-backed room and seat reservation, idempotent admission, authorization, and lifecycle transitions.
- Employee directory, opaque hashed bearer credentials, short-lived one-time email challenges, expiration, revoke/disable logic and audit events.
- Email login off by default; delivery adapter must be approved and explicitly supplied. No public signup and no privileged email-only session. Host/admin MFA sessions in tests are **synthetic fixtures**, not a real identity integration.
- No HTTP endpoints, cookies, IdP, email service, real media, screen sharing, recording, user interface or deployment configured.

Read [architecture](docs/architecture/phase-1.md), [Phase 2 notes](docs/architecture/phase-2.md), and [verification](docs/architecture/verification.md). Before a live service, complete production DB least privilege, identity integration and MFA, HTTP security, audit retention/access, incident workflows, media eviction/reconciliation and load/testing review. Do not give untrusted callers database access.

Repository externally synced only once scoped owner permission is available; this is a local development checkpoint. Do not commit secrets, real employee/customer data, private meeting links, recordings or operational configuration.
