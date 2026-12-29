# OneSmarter Connect — Phase 1 Architecture & Security Design

**Status:** Proposed, pending owner and company review. Not implemented, tested, certified, or deployed.
**Repository:** `yashtayade3105/OneSmarter_Meetings`
**Selected design direction:** SILVERLINE
**Scope:** A standalone, original browser-based enterprise meeting product; no dependency on the Kiryava application.

## 1. Product goals and boundaries

The first release replaces ordinary internal meeting workflows: scheduled and recurring sessions, ad-hoc calls, invitations, waiting room, screen presentation, chat, moderation, private recordings, and meeting history. Zoom and Google Meet are functional reference points, not interface templates.

Initial design capacity: two simultaneously active rooms with up to 13 participants per room, **one host plus twelve employees** (26 concurrent seats). This capacity was confirmed by the owner and is an engineering acceptance target, not a measured capacity. Phase 3 provisionally caps overlapping scheduled occurrences at two as well; this conservative calendar policy is subject to owner confirmation. A 60-minute simultaneous-room stress test is the minimum proposed performance gate; no arbitrary session-duration limit is implied.

Out of the first release: public broadcast, SIP/PSTN dial-in, native desktop/mobile clients, breakout rooms, large events, AI transcription, external guest self-registration, automated publishing, and certified regulatory compliance. Add advanced features only after the core is stable and requirements are approved.

## 2. Architecture overview

A modular monolith is appropriate at this scale; separate the media-intensive workloads without introducing avoidable microservice complexity.

```mermaid
flowchart TD
  Browser[Employee browser] -->|HTTPS| Web[Next.js web application]
  Web -->|HTTPS / authenticated events| API[NestJS control plane]
  API --> IdP[Approved company identity provider]
  API --> DB[(PostgreSQL)]
  API --> Queue[(Redis transient jobs)]
  API -->|Scoped admission grants| Browser
  Browser <-->|WebRTC / TURN TLS fallback| SFU[Self-hosted LiveKit SFU]
  SFU -->|Verified events| API
  API --> Worker[Recording orchestration worker]
  Worker --> Egress[Isolated recording worker]
  Egress --> Storage[(Private object storage)]
  API -->|Authorized signed download| Browser
  API --> Monitor[Metrics and redacted audit logs]
  SFU --> Monitor
```

### Technology decisions (proposed)

| Responsibility | Choice | Rationale |
|---|---|---|
| Web | Next.js + React + strict TypeScript | Responsive browser application and reusable components |
| Control plane | NestJS + TypeScript | Dependency injection, typed boundaries, modular services |
| Database | PostgreSQL | Transactions, constraints, authoritative room admission |
| Media | LiveKit self-hosted SFU + WebRTC | Independent media forwarding instead of P2P mesh |
| Connectivity | Authenticated TURN over supported UDP/TLS paths | Corporate-network and NAT fallback |
| Jobs | Redis where needed; durable intent in DB | Bounded transient queues, not authoritative room capacity |
| Recording | LiveKit Egress, private S3-compatible storage | Isolate compute and preserve recordings through restarts |
| Dev tooling | Docker Compose; lockfile-pinned releases | Repeatable development and integration tests |
| Testing | Vitest, Playwright, API and media load tests | Contract, browser, race, and operational verification |
| Release | CI, reviewed PRs, environment separation | Traceable builds, controlled changes and rollback |

Do not select production hosting, version pins, or paid providers until the foundation review. Review third-party licenses and security support. Use adapters around the media service, storage, identity and notifications, not speculative abstractions around every function.

## 3. Module contracts and proposed repository layout

- **Identity:** OIDC identity verification, tenant membership, role checks, session revocation.
- **Directory:** employee identities, display names, roles and approved lifecycle; avoid unnecessary personal data.
- **Scheduling:** time-zone aware recurrence, calendar conflict detection, invitations and reminders.
- **Admission:** meeting eligibility, room/seat allocation, host decisions, restricted media grants.
- **Rooms:** explicit lifecycle, lock state, co-host delegation, participant reconciliation and event handling.
- **Media:** browser device state, SFU adapter, connection recovery, presentation state, quality indicators.
- **Collaboration:** chat, participant list, raise hand and reactions; later polls/whiteboard.
- **Recordings:** consent state, worker lifecycle, retention and authorized downloads.
- **Audit:** tamper-resistant security-relevant events with redaction and retention limits.
- **Operations:** health checks, metrics, alerts, backup and incident runbooks.

```
apps/web             SILVERLINE dashboard, calendar, lobby, room
apps/api             modular control plane, HTTP/events contracts
apps/workers         notifications and recording orchestration
packages/ui          accessible design system
packages/contracts   shared versioned request/event schemas
packages/config      typed configuration validation
packages/media       provider-facing media interface
infrastructure/     compose, SFU, networking, observability
database/           migrations and synthetic fixtures
tests/              unit, integration, e2e, load, security
docs/               architecture, ADRs, security, API, runbooks
.github/workflows/  quality gates
```

Use explicit public interfaces. No direct cross-module table writes. Validate input server-side, use strict linting and type checking, documented errors, deterministic migrations and stable event versioning. Avoid mock/demo routes in production builds.

## 4. Authoritative state and admission invariants

Proposed tables: users, memberships, meetings, recurrence_rules, occurrences, room_slots, room_instances, reservations, participants, invitations, recording_jobs, consents, audit_events, idempotency_keys and outbox_events. Define indexes, uniqueness and retention policies during schema review.

Room state machine: SCHEDULED -> STARTING -> ACTIVE -> ENDING -> ENDED. STARTING can expire or become FAILED; a cleanup/reconciliation job safely releases abandoned slots. An occurrence and a live room instance are distinct.

Two tenant slot rows are acquired atomically in a database transaction; reservations include unique owner, expiry and generation/fencing identifier. Starting rooms consume capacity. Lock tenant/room rows in consistent order. Acquire a seat on server-side admission, not on browser click. Repeated requests use idempotency keys; reconnects reuse stable participant identity and must not consume additional seats. DB constraints, transaction locks, SFU permission limits, expiring leases and verified event reconciliation enforce the cap. Never count-then-insert without concurrency protection.

Only issue scoped short-lived media credentials after eligibility, capacity, waiting-room and host approval checks. Failure between reservation and token issuance needs safe compensation; expiry cannot evict a healthy participant merely because an old token expired. Cleanup must check state/generation to avoid invalidating a new reservation.

For calendar reservations, decide whether future overlapping occurrences also count against two slots. Store UTC instants with the original IANA zone and recurring wall-clock intent; handle DST and cancellation of individual occurrences. Prevent overlap races at schedule time if reservation-based policy is selected.

## 5. Identity, authorization and threat model

Single organization initially. Owner reported normal email accounts / unsure about provider. Research approved identity options; plan invite-only employees and no public signup. Production authentication remains blocked until the approved identity provider or secure credential lifecycle is selected. Approved guests are off by default. Use company IdP MFA policy, especially for privileged roles; deny by default.

| Role | Capabilities |
|---|---|
| Employee | Join authorized meetings, use permitted media and collaboration |
| Host | Schedule/start own meeting, approve guests, moderate, end meeting |
| Co-host | Explicit delegated controls scoped to that meeting |
| Admin | Directory policy and operations management; recording access governed separately |
| Approved guest (later) | Expiring invitation and host admission only |

Controls: OIDC state/nonce/PKCE where appropriate; secure HttpOnly cookies; CSRF protection; exact trusted origins; verified issuer/audience/signatures; safe redirect validation; session rotation and server-side revocation; resource-level authorization on every API/event; input schema and bounded payload validation; rate limits and abuse controls; invite digests and one-use or explicitly limited redemption; opaque room and participant identifiers; signed provider events and replay/idempotency checks; constrained storage keys and authorized expiring URLs. Keep service keys server-side, isolate staging from production, and never log tokens, media, transcripts or unnecessary personal details.

| Threat | Required mitigation and verification |
|---|---|
| Outsider or wrong tenant joining | Membership and admission checks; test wrong issuer, tenant and expired invitation |
| Cross-room IDOR | Server-side object authorization; test unauthorized room/history/recording requests |
| Role escalation | Server-derived permissions, audit changes, test employee moderation requests |
| Stolen or replayed media grants | Short TTL, scoped identity/permissions, deny reissuance, test replay and eviction |
| Event spoofing | Verify signature and timestamp, reject replay, validate state transitions |
| Stored XSS/chat injection | Escape output, validate inputs, CSP and safe rendering, adversarial tests |
| Resource exhaustion | Per-tenant room and seat quotas, per-user rate limits, bounded recording concurrency |
| Recording exposure | Notice/consent, private storage, ACL on list/download/delete, expiring signed links |
| Supply chain | Lockfiles, dependency scanning, SBOM, reviewed builds and updates |
| Misconfiguration/data loss | Least privilege, secrets rotation, encrypted backups and restore drills |

Important limitation: self-hosted LiveKit does not provide the same native token revocation as LiveKit Cloud. Removal alone may not invalidate a cached token. Design strict rejoin prevention and test it against the actual media service; if verified admission cannot be enforced, block the claim or close/rotate the compromised room safely. Token expiry is not automatic disconnection of active media. Normal transport encryption is not end-to-end encryption. Server-side recording requires decryptable media; provide clear information and do not label such calls E2EE. No claim of vulnerability-free or compliant software before independent assessment.

Target OWASP ASVS Level 2 verification, security scanning and an authorized staging penetration test. Release gate: no known unresolved critical/high findings; medium risks documented and explicitly accepted; incident-response and data recovery verified.

## 6. SILVERLINE experience

Palette proposals: background #F2F4F8, surface #FFFFFF, text #202C3B, accent #B91C2C. Test contrast, focus rings, keyboard navigation, reduced motion, touch targets, screen reader labels and zoom. Semantic recording, leave, connection and warning states must use icons/text as well as color.

- Home: new meeting, join, meeting runway, upcoming calendar and real capacity indicators.
- Scheduler: recurrence, timezone, editable occurrence and accessible conflict feedback.
- Pre-join: camera/microphone/speaker selection, device test, explicit permissions and waiting-room state.
- Room: responsive 13-person gallery, active speaker, people/chat panel, labeled controls and safety indicators.
- Presentation: prioritize shared content in-app automatically; fit without cropping, participant strip, user-initiated native fullscreen and explicit exit. Never forcibly enter browser fullscreen.
- Camera/mic state: explicit published/muted/ended track events; detach stale video and immediately show accessible avatar on camera off. Distinguish network failure from deliberate mute.
- Recording: host action, participant notice and consent workflow, reliable indicator, recording status and private download history.
- Admin: scoped employee and policy management, audit/health as authorized.

## 7. Recording and retention

Recording is off by default. Require approved role, explicit visible notice and company-approved consent policy; handle new joiners, withdrawal, stopping or pausing, and audit outcomes. Isolate encoding workloads; keep durable recording job transitions PENDING -> RUNNING -> FINALIZING -> READY/FAILED -> DELETED. A failed upload is not marked ready. Keep content in encrypted private object storage, limited retention, verified deletion, ACL-checked expiring links and quota enforcement. Do not retain recordings in application RAM. Retention period, eligible viewers and download rights require owner approval. No AI transcription before separate privacy review.

## 8. Infrastructure and capacity hypothesis

Free local demonstration with synthetic accounts and Docker Compose is feasible given adequate hardware. Production requires publicly reachable media networking, valid TLS, adequate sustained bandwidth, secured TURN fallback, backups, monitoring and recording storage. Start with one dedicated media node as a test configuration, not a production guarantee. Separate recording compute and control/database where appropriate; avoid Kubernetes at this scale unless evidence supports it.

Illustrative bandwidth envelope: 26 users publishing 1.5 Mbps video + 0.05 Mbps audio ≈ 40 Mbps inbound. If each receives 12 peers averaging 0.65 Mbps, total media forwarding ≈ 203 Mbps outbound; two 2 Mbps screen shares to 12 receivers each add ≈ 48 Mbps. With overhead and variability target ~350 Mbps sustained outbound test headroom, ideally a 1 Gbps network interface. Actual bitrate/adaptive subscriptions, transport relays and screen shares vary. Start media-node sizing experiments around 4 vCPU/8 GB, benchmark CPU, RAM, packet loss, TURN paths and two recording jobs separately. No claim that this size or a free hosting plan guarantees production capacity.

## 9. Test and release acceptance matrix (targets)

| ID | Verification | Pass criterion |
|---|---|---|
| CAP-01 | Two independent rooms, 13 participants each | 60 minutes simultaneous A/V and screen share; no fatal errors |
| CAP-02 | Concurrent room start and join races | Third room and fourteenth distinct seat rejected; no leaked slot |
| CAP-03 | Disconnect/reconnect and stale leases | Correct identity, no double count, stale allocations cleaned |
| MED-01 | Camera and mute toggles repeatedly | No frozen frame after deliberate camera off; correct state and resumed video |
| MED-02 | Screen sharing across browsers | Content focused, visible, manual fullscreen and restoration |
| MED-03 | Warm join under healthy measured test network | Proposed p95 under 5 seconds, excluding human waiting-room delay |
| MED-04 | Media quality / reconnect | Proposed regional healthy-network p95 media delay under 300 ms; reconnect within 10 s after short disruption; report method and failures |
| NET-01 | Restrictive network, TURN-only and loss | Verified fallback; degrade video gracefully and preserve audio when possible |
| REC-01 | Two simultaneous approved recordings | Explicit notice, ready playable outputs, correct authorization |
| REC-02 | Failure, retention and revoked access | No false ready state, private access checks, documented deletion |
| AUTH-01 | Role, tenant, invite, token and session abuse | All prohibited actions denied and auditable |
| SEC-01 | Security pipeline and authorized staging evaluation | No unresolved critical/high findings |
| OPS-01 | Restore and rollback drill | Verified restoration, documented recovery time and data loss |
| UX-01 | Browser/device/accessibility matrix | Chrome, Edge, Firefox desktop plus supported mobile paths; report known unsupported features |

Use synthetic media and accounts in load tests. Preserve reproducible commands, configuration, environment, measured distributions and failure logs; API-only synthetic clients cannot certify real media capacity. Test in staging with permission. Report reliability targets as targets until demonstrated.

## 10. Phase gates and architecture decisions

1. **Architecture:** confirm requirements, acceptance metrics, identity provider, recording policy, repository ownership and private access. Approve ADRs: SFU, auth/session, slot semantics, retention, deployment model, monitoring/recovery.
2. **Foundation:** repo scaffolding, contracts, validation, CI, local compose and test harness; no demo bypass in production.
3. **Identity and scheduling:** membership, roles, invitations, recurrence and concurrency tests.
4. **Meeting core:** media adapter, device/lobby flow, room controls, robust guest admission, reconnect and presentation.
5. **Collaboration and recording:** chat, moderation and private recording lifecycle; test consent and downloads.
6. **Hardening:** load testing, security review, accessibility, operational drills, release checklist.
7. **Management demonstration:** working staging build, clear capabilities and documented limitations.
8. **Production:** approved hosting budget, operational owner and security review; controlled rollout and rollback.
9. **Optional enhancements:** whiteboard, polls, captions and authorized AI meeting minutes.

Every gate requires written evidence and review before the next risk-bearing stage. Use feature branches, reviewable pull requests, no secrets in source, branch protections when administrator access exists, dependency scans, migration compatibility and release notes.

## 11. Owner decisions blocking implementation

- Confirm two active-room vs calendar-reservation slots. The capacity is confirmed: 1 host + 12 employees per room.
- Company identity provider is currently unknown; confirm approved IdP or invite-only credential lifecycle before enabling production login.
- Confirm recording retention, consent and viewers/downloaders; guest policy.
- Confirm company-approved ownership, repository privacy, connector write permissions and release authorization.
- Confirm target devices/browser support, meeting duration expectations and production budget after demonstration.

SILVERLINE and 13 participants per room are confirmed by user selection. Other decisions above remain proposed. This file is a review draft, not implementation approval.

## 12. Reference documentation

- Zoom participant management: https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0065566
- Google Meet premium feature catalog: https://support.google.com/meet/answer/10459644
- LiveKit self-hosting and VM: https://docs.livekit.io/transport/self-hosting/vm/
- LiveKit recording service: https://docs.livekit.io/transport/self-hosting/egress/
- LiveKit access tokens: https://docs.livekit.io/frontends/reference/tokens-grants/
- OWASP ASVS: https://asvs.owasp.org/
- OWASP WebSocket Security: https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html
- PostgreSQL locking: https://www.postgresql.org/docs/current/explicit-locking.html
