# Verification history

## Foundation v0.1
Strict TypeScript passed; 16 domain tests and 8 SILVERLINE normal-text contrast tests passed (24 total).

## Foundation v0.2
Node 24, npm 11, Linux x64. Pinned dependencies; lockfile installation with scripts disabled. A temporary, authenticated PostgreSQL 17.12 cluster runs on loopback with random credentials, controlled shutdown and cleanup. All 39 tests passed in the full check: 16 domain, 8 palette, 15 PostgreSQL integration cases. Integration cases cover concurrent room/seat limits, constraint and host/lifecycle integrity, authorization isolation, replay/expiry, employee revocation and redacted audit. Initial temporary-database startup needed Unix sockets disabled. Original embedded-postgres process-wrapper teardown was flaky; replaced with explicit binary process lifecycle. Refer to Phase 2 notes for limitations.

Tests do not prove live media reliability or security certification. No HTTP server or production identity provider, MFA delivery, database roles, video/recording/room UI or deployment exists yet. No paid services or company data.

GitHub write remains pending; owner installation not present in connected account. No remote commit was made.

Final regression: after the harness fix, the full suite passed three consecutive repeated runs (39/39 each). npm audit --audit-level=high returned zero reported advisories for the current lockfile, including dev dependencies. This is a package advisory check only, not a penetration test or guarantee of security. The development PostgreSQL binary wrapper package is a prerelease packaging dependency and used only for testing; the server version itself is PostgreSQL 17.12.

## Foundation v0.3
Added recurrence unit tests and real HTTP integration tests against compiled NestJS with PostgreSQL, including concurrent scheduling, private calendar export, waiting-room eligibility and one-time email login cookie/logout headers. Strict type checking and build have passed. Full final check: 57 tests passed, 0 failed/skipped (39 previous tests plus 6 recurrence, 11 HTTP integration, and 1 local-runner configuration test). Package advisory scan reported 0 known advisories in this lockfile (not proof of comprehensive security).
