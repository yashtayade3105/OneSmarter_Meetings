# Phase 2: PostgreSQL & verified identity foundation

Status: **Local implementation**, policy and company-approved production services pending.

## Data invariants

Migrations 001 and 002 have immutable checksums recorded in schema_migrations, applied in one transaction under an advisory migration lock. Organization IDs and employee IDs are opaque. Tenant-scoped foreign keys and unique constraints isolate relations. Room slots are numbered 1–2 and occupied by starting, active or ending rooms. Partial unique index enforces one live reservation per slot. Only a verified end transition releases a slot. Seat numbers 1–13 are unique by room; seat one is the assigned host, seats 2–13 are employees. Invalid lifecycle transitions and direct host/slot identity changes are rejected by database triggers.

Use a single short transaction with READ COMMITTED, lock the organization row first, revalidate the session and employee membership/role, then mutate room/participants and insert audit events in that transaction. No network, media or email calls inside the transaction. This organization-level serialization is deliberately simple at 26 seats. Future scale needs profiling and proven lock-order changes. The service returns domain errors; future HTTP layer must map errors without leaking data. All future directory/role/policy mutation paths must follow the same lock protocol; DB migration requires separate least-privilege operator process. Untrusted clients cannot call the worker service.

Room confirmation is an internal worker boundary only. A future provider adapter needs verified, replay-safe and correlated media events; room leases, media shutdown/reconciliation and restart recovery need implementation before public use. Participant disconnect or disable does not automatically evict active SFU connections today. No tokens are issued to a media service.

## Identity and audit

The organization defaults to email login disabled. The owner reported normal email accounts / provider uncertain. Implemented a gated ordinary employee email-link flow: random 256-bit tokens, only SHA-256 digests persisted, 10-minute single-use challenge, per-employee one-minute issuance throttle, 8-hour session. Unknown, inactive, nonemployee or disabled-policy accounts receive same acknowledgement, and delivery failure does not expose account existence to callers. A configured delivery adapter receives the link secret; no token returned to request caller. No real delivery configured. Host/admin cannot receive email-only login or use an email-assurance session; real approved IdP with MFA or equivalent verified authentication must be integrated before a live login. Synthetic privileged sessions exist only as test fixtures. No self-signup or privileged provisioning route.

All sensitive operations revalidate expiry, assurance, role and activity. Admin disable atomically deactivates the employee and revokes sessions and outstanding email challenges. Self-disable prohibited. An authorized disable still needs live-media eviction and recording policies before enabling that workflow against active calls. Log scoped action/actor/target/room IDs, not email addresses or bearer credentials. Audit table is append-only by service convention; production database privileges, tamper-resistance, retention, exports and independent monitoring remain required.

HTTP endpoints, TLS, server-managed session cookies with Secure/HttpOnly/SameSite, CSRF, timing/enumeration defenses, IP/account-wide throttles, abuse monitoring, approved IdP/MFA, operational secrets and session idle/refresh policy are required before making auth public. Never treat an unverified caller-supplied principal as a trusted identity. No authentication bypass.

## Database test method

Independent node-postgres pool connections issue concurrent asynchronous requests to a genuine local PostgreSQL 17.12 server, not a fake database. Three room start attempts yield two successes; 19 competing admissions per room yield twelve employee seats and seven capacity rejections (plus host), and duplicate admissions reuse existing seats. Database constraints are also tested directly. Concurrent redemption grants exactly one session. Tests use synthetic identities, no company data, no real email, local random credentials, loopback-only server, controlled process teardown.

This is database/auth-control-plane testing, not full WebRTC load testing. No recording or network infrastructure has been deployed.

## Next stage

Versioned HTTP API with strict DTO validation, verified session middleware, safe error mapping, rate limits and approved auth provider; scheduling and occurrence persistence; invitation and room-admission workflow. Add the SILVERLINE browser UI and LiveKit integration only with verified media gating, lifecycle/reconciliation, and network acceptance tests.
