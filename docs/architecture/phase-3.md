# Phase 3: scheduling and versioned control-plane API (v0.3)

Status: local implementation and integration testing; not deployed. No real identity provider, email delivery, media server, production database, or company data configured.

## Scheduling policy and boundaries

- At most two concurrent scheduled occurrences as a conservative initial booking policy. This is additional to two live-room slots; scheduling success is not a guarantee that an ad-hoc active room will be free.
- Prevent a host from overlapping their own scheduled meetings.
- Recurrence: one-off, daily or weekly. One to 30 occurrences, interval 1–4, duration 5–480 minutes, bounded to 366 days. No infinite recurrence. Store original IANA timezone and wall-clock start, plus UTC start/end on each occurrence.
- Local time recurrence retains wall-clock time across DST; reject an ambiguous or nonexistent time instead of silently shifting it.
- Serialize schedule creation using the same tenant lock as room mutations. Half-open interval sweep ensures true simultaneous overlap does not exceed two. No false conflict when two existing bookings overlap different portions of new time. Validate all occurrences before committing series. This is transaction-enforced application policy, not a database exclusion constraint.
- Cancel a single occurrence, retain its series peers; cancellation releases calendar capacity. A room that has already been reserved cannot be cancelled through this endpoint, and must use trusted meeting shutdown workflow later.
- Only invited, active internal employees can see/access occurrence details or request waiting-room admission; host can invite, view waiting list, admit or reject. Waiting opens 15 minutes before scheduled start and expires at scheduled end.
- An invitation is an organization-scoped database entitlement, not an external email link or public invite. No invitation emails are sent. One waiting request per invited participant, idempotent repeat. Admitting requires an internally reserved and active media room, revalidates membership/role and atomically assigns the seat. A rejection is not silently reset.
- Internal scheduler.reserveOccurrence is not exposed as a public endpoint and cannot start real media. Test worker activation is internal only. No fabricated media provider response, credentials or join URL.
- Private ICS export in UTC with escaped/folded text, no meeting token or attendee email. This is calendar-file integration, not Google/Microsoft calendar synchronization or actual reminder delivery.

## API routes

All routes are under /v1. Unauthorized or invalid operations fail closed. Health is liveness only.

| Method | Path | Purpose |
|---|---|---|
| GET | /health | Minimal liveness, media not configured |
| GET | /me | Current authenticated employee |
| POST | /auth/email/request | Gate one-time login email by approved service policy |
| POST | /auth/email/redeem | Redeem one-time token; HttpOnly session cookie only |
| POST | /auth/logout | Revoke stored session, clear cookie |
| GET | /meetings?from=&to= | Scoped calendar range; max 93 days, 500 results |
| POST | /meetings | Create scheduled one-off or recurring series |
| GET | /occurrences/:id | Authorized occurrence details |
| POST | /occurrences/:id/cancel | Cancel unreserved occurrence |
| POST | /occurrences/:id/invitations | Host invites existing employee by opaque ID |
| POST | /occurrences/:id/waiting-room | Invited employee requests admission |
| GET | /occurrences/:id/waiting-room | Host waiting list |
| POST | /occurrences/:id/waiting-room/:employeeId/decision | Host admit or reject |
| GET | /occurrences/:id/calendar.ics | Authorized private ICS download |

## HTTP security boundary

NestJS controllers use strict Zod DTO validation, parameterized SQL, server revalidation of session/role, status-code allowlist with redacted errors, Helmet, no-store, bounded JSON parser (16 KiB), no permissive CORS, exact configured HTTPS Origin plus non-simple custom X-OneSmarter-CSRF: 1 on mutations. Session bearer secret is returned only as __Host-onesmarter_session Secure/HttpOnly/SameSite=Strict cookie (Path=/, no Domain); not in JSON. Reject duplicate session cookies. Passwordless email login remains disabled by default and privileged hosts/admins need approved MFA. Test-only privileged sessions are inserted in integration fixtures; no runtime login bypass.

One-process bounded per-IP rate limiter with stricter auth routes, database per-account email throttle. Real production needs trusted-proxy policy, distributed rate limiting and abuse protections, approved MFA/identity provider and mail delivery, secure reverse proxy, least-privilege DB users, secret rotation, monitoring and independent security assessment. Audit entries have scoped opaque IDs rather than bearer tokens. Scheduling admission has no media trust until a signed provider-event adapter is wired.

## Local operation

Use a dedicated local PostgreSQL server. Set DATABASE_URL (local host only, no query overrides), APP_ORIGIN (exact HTTPS origin; not an application-provided browser proxy), optional API_PORT (>=1024). No passwords in source. Build, run migrate:local with owner-approved DB migration credentials, then start:api with least-privilege application credentials once configured. Engineering runner binds 127.0.0.1, requires migrated database, has no email delivery or live media. API factory supports real integrations later. No public bind or production bootstrap route.

## Test scope

Use temporary real PostgreSQL, synthetic employee sessions and a capture-only email adapter, local HTTP fetch. Confirm database and API permission boundaries, recurring time calculations, booking races, waiting-list access and rejection, private ICS, cookie headers and revocation, origin and payload protections, rate limiting. This is not browser media testing or penetration test. Production readiness is not claimed.

## Next phase

SILVERLINE Next.js front-end and secure API client using same-origin proxy/cookies, accessible calendar, pre-join lobby and device checks. Complete approved identity and actual LiveKit/media integration in isolated staging with signed provider events, token controls, leases and recovery. Then moderation, recordings, observability and actual two-room 26-participant media load test.
