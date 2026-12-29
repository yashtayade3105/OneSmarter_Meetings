<div align="center">

# OneSmarter Connect

**Private collaboration, scheduled meetings and real-time teamwork.**

SILVERLINE · Engineering preview · v0.6.0

![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6)
![Node.js](https://img.shields.io/badge/Node.js-24-339933)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1)
![Release](https://img.shields.io/badge/release-engineering%20preview-64748B)

</div>

An original meeting platform designed for OneSmarter's internal teams, built around a modular control plane and an independently deployable, open-source media plane. The product goal is reliable scheduled and on-demand collaboration without compulsory paid conferencing SaaS.

> **Release status:** Local engineering preview, not a production-certified conferencing service. The real SFU test must pass on a normal network-capable host before live usage. No company data is required for the demo. The repository must not contain live credentials or employee records.

## Table of contents

- [Capabilities](#capabilities)
- [Architecture](#architecture)
- [Repository structure](#repository-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Development and testing](#development-and-testing)
- [Security and privacy](#security-and-privacy)
- [Capacity and deployment gates](#capacity-and-deployment-gates)
- [Roadmap and documentation](#roadmap-and-documentation)
- [Contributing and repository history](#contributing-and-repository-history)

## Capabilities

| Area | Engineering implementation |
| --- | --- |
| Workspace | Original responsive SILVERLINE UI; host, employee and administrator views |
| Identity | Tenant-scoped employee directory, hashed session and one-time token handling, role and assurance checks; production delivery/SSO pending |
| Scheduling | One-time, daily and weekly meetings; time-zone aware conflicts; invitations, waiting-room admission, calendar export and future-series cancellation |
| Media | Self-hosted LiveKit adapter and signed participant grants; camera, mic, desktop sharing and focus layouts; real-media verification pending |
| Collaboration | Chat, hand raising, reactions and host mute through authorized provider calls |
| Recording | Explicit consent per recording request; bounded host-local display capture with download; not a server archive |
| Reports | Observed media-presence samples, host attendance export, bounded administrator analytics |
| Operations | Versioned SQL, typed contracts, local synthetic demo, regression tests and release checklist |

## Architecture

The control plane authorizes every request. Clients never receive the SFU signing secret. Media flows between authorized clients and the SFU, not through the HTTP application.

```mermaid
flowchart LR
    U[Employee browser] <-->|HTTPS / session cookie| API[NestJS control plane]
    API --> A[Identity and authorization]
    API --> S[Scheduling and admission]
    API --> C[Collaboration and reporting]
    A --> DB[(PostgreSQL)]
    S --> DB
    C --> DB
    API --> M[Media provider adapter]
    M --> SFU[Self-hosted LiveKit SFU]
    U <-->|Authorized RTC media| SFU
```

| Layer | Technology / responsibility |
| --- | --- |
| Web | React, Vite, TypeScript, Lucide icons, original theme |
| API | NestJS, validated inputs, scoped authorization |
| Persistence | PostgreSQL, transactional constraints, immutable migrations |
| Media | LiveKit client/server SDKs and separately hosted SFU |
| Quality | Strict TypeScript, Node test runner, real PostgreSQL, Playwright browser checks |

## Repository structure

```text
apps/
  api/                 HTTP application and local runner
  web/                 Responsive browser workspace
packages/
  auth/                Identity, sessions and employee directory
  contracts/           Shared domain contracts
  meetings/            Meeting rules
  scheduling/          Recurrence, capacity and calendar logic
  persistence/         Database access and migration runner
  media/               SFU abstraction and lifecycle coordination
  collaboration/       Chat, reactions, recording consent
  reports/             Observed attendance and aggregate statistics
  ui/                  SILVERLINE design tokens
database/migrations/   Ordered, checksum-checked SQL migrations
infra/livekit/         Local SFU configuration example
scripts/               Local setup and synthetic demonstration
tests/                 Unit, integration and browser checks
docs/                  Design decisions, policies and operations
.github/               CI workflow and contribution templates
```

## Getting started

Requirements: Node.js 24, npm, OpenSSL, non-root Linux x86-64 or WSL for the included temporary PostgreSQL test harness.

```bash
git clone https://github.com/yashtayade3105/OneSmarter_Meetings.git
cd OneSmarter_Meetings
npm ci --ignore-scripts
npm run check
npm run demo:local
```

Open the **exact loopback HTTPS URL printed by the demo**. Enter a one-time synthetic access code from the terminal for the desired role. Use separate browser profiles for host and employee. The local test certificate is self-signed; only trust the known local test endpoint. Stop with Ctrl+C. The demo creates its own temporary database; it will refuse a pre-existing DATABASE_URL. No real employee credentials are needed. This default demo does not configure media.

### Local media test

On a suitable network-capable Linux x86-64/WSL host:

```bash
bash scripts/install-livekit-local.sh
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run demo:local
```

The installer verifies the pinned LiveKit binary checksum. The synthetic demo creates local-only ephemeral credentials. Host starts the meeting, employee requests admission, host admits the employee, then both enter. This is an engineering environment only.

## Configuration

See [.env.example](.env.example) for placeholders. Export values in the shell or an approved private environment manager; the normal runner does not load an env file automatically.

| Variable | Local usage |
| --- | --- |
| DATABASE_URL | Dedicated loopback PostgreSQL database |
| APP_ORIGIN | Exact trusted HTTPS frontend origin |
| API_PORT | Optional loopback API port (default 8080) |
| LIVEKIT_INTERNAL_URL | Optional private SFU HTTP endpoint |
| LIVEKIT_PUBLIC_URL | Optional client-facing WSS origin |
| LIVEKIT_API_KEY | Optional private server key |
| LIVEKIT_API_SECRET | Optional private server signing secret |

Set all four SFU variables together or none. For the normal runner, configure the dedicated database and trusted TLS reverse proxy:

```bash
npm run build
npm run migrate:local
npm run start:api
```

The normal runner is deliberately loopback-only and does not include the demo login endpoint. Production authentication/delivery and network configuration require separate integration and review.

## Development and testing

```bash
npm run typecheck
npm run build
npm test
npm audit --audit-level=high
npx playwright install chromium
npm run test:browser
npm run test:browser:collaboration
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run test:browser:media
```

| Check | Evidence |
| --- | --- |
| Unit and integration | Domain, recurrence, identity, actual PostgreSQL/NestJS, provider contracts, collaboration and recording lifecycle |
| Browser control plane | Synthetic HTTPS demo with real API/database, no live media |
| Browser collaboration | Controlled API fixtures; not SFU evidence |
| Browser real media | Actual SFU required; no mocked fallback |

See [verification history](docs/architecture/verification.md) for measured results and unresolved limitations. CI is configured to run non-media checks; its hosted run status is not asserted here.

## Security and privacy

- Separate tenant, role, session and admission authorization checks.
- Private credentials and session token digests; no secrets in browser bundles or history.
- Server-authorized, bounded recording consent; no recording upload. Host-local display capture is limited to 15 minutes and 128 MiB, and the retained browser download expires after an hour while the page remains open. Audio capture depends on the selected surface and browser.
- Room/roster change and recording revocation safeguards; polling and external recorder limitations remain.
- Observed attendance is based on authorized media samples, not an exact duration claim.
- No participant-to-participant E2EE claim. Production MFA/SSO, TURN, privacy policies, threat model validation and penetration testing remain release gates.

See [Security policy](SECURITY.md) and [collaboration policy](docs/architecture/collaboration-policy.md).

## Capacity and deployment gates

The product target is **2 simultaneous rooms × (1 host + 12 employees) = 26 participant seats**. Synthetic control-plane tests are not a real 26-person RTC load result. An actual self-hosted SFU requires compute, network bandwidth, reliable connectivity and TURN fallback. Free local development does not mean unlimited free production hosting.

The verified SFU binary could not start in the restricted development environment because route enumeration was denied. Full camera/audio/share and two-room real-media certification are still required. Follow the [release checklist](docs/operations/release-checklist.md) before connecting real employees.

## Roadmap and documentation

| Phase | Design |
| --- | --- |
| 01 · Foundation | [Domain and system design](docs/architecture/phase-1.md) |
| 02 · Identity | [Persistence and security](docs/architecture/phase-2.md) |
| 03 · Scheduling | [API and recurrence](docs/architecture/phase-3.md) |
| 04 · Workspace | [Responsive web UI](docs/architecture/phase-4.md) |
| 05 · Media | [Self-hosted media integration](docs/architecture/phase-5.md) |
| 06 · Collaboration | [Collaboration and reporting](docs/architecture/phase-6.md), [recording](docs/architecture/phase-6-recording.md) |
| Next · Release | Corporate login, actual media/capacity tests, deployment, monitoring and incident response |

## Contributing and repository history

Read [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), [local development](docs/operations/local-development.md) and [architecture decision records](docs/adr/0001-foundation.md).

History is reconstructed from the real saved development checkpoints, grouped by logical file changes with simple English messages. No empty or backdated commits are used. Phase tags identify coherent checkpoints; intermediate feature commits may require subsequent related changes to build. The final release checks apply to the tested version, not every historical commit.

This project is intended for company use. No open-source license or permission to redistribute company code is granted by this README. Repository visibility and licensing require the owner's approval.
