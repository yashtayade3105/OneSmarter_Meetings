# OneSmarter Connect — SILVERLINE workspace 0.5

Private employee meeting application: React/TypeScript/Vite, NestJS, PostgreSQL and self-hosted LiveKit SFU integration. Control-plane target: two concurrent rooms with 1 host + 12 employees each; **actual 26-person media performance is not yet certified**.

## Local scheduling showcase (synthetic)
Node.js 24, npm, OpenSSL, a non-root Linux/WSL account.

```sh
npm ci --ignore-scripts
npm run check
npm run demo:local
```

Open the exact loopback HTTPS demo URL and use its one-time synthetic entry code. Temporary database and self-signed local test certificate, no real company credentials. Stop with Ctrl+C. This mode has no media provider configured.

## Local SFU showcase (no paid cloud account)
On a normal network-capable Linux x86_64/WSL machine, run:

```sh
bash scripts/install-livekit-local.sh
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run demo:local
```

The official binary is pinned to LiveKit 1.14.1 and its SHA-256 is verified. Random local server keys and isolated synthetic database are created for the demo. Use separate profiles for host and employee, open the imminent synthetic meeting, host starts, employee requests admission, host admits. Both can enter with camera/mic off. No real employee data. This mode is for engineering tests, not public access.

**Current blocker:** The verified LiveKit executable failed at network route enumeration in the restricted development sandbox (`netlinkrib: operation not permitted`). Live media transport has not passed e2e yet. The required local real-media test must pass before claiming availability or capacity.

## Verification
```sh
npx playwright install chromium
npm run test:browser
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run test:browser:media
```

Control-plane tests run actual PostgreSQL and NestJS; provider failure scenarios use an explicit simulated provider and real signed JWTs. SDK REST contract uses a loopback Twirp-shaped test fixture, not actual media. The last command requires an actual SFU and never substitutes simulated media.

## Normal local API + web runner
Set DATABASE_URL (dedicated local development database), APP_ORIGIN (exact trusted HTTPS origin), optional API_PORT. Optional media configuration requires all four variables: LIVEKIT_INTERNAL_URL (not public; loopback), LIVEKIT_PUBLIC_URL (exact WSS origin), LIVEKIT_API_KEY and LIVEKIT_API_SECRET. Use the reviewed pinned SFU settings, including room auto-create=false and token revocation. Keep the key/secret in private environment configuration, never in Git or browser. Configure a trusted TLS proxy and RTC reachability before media use.

```sh
npm run build
npm run migrate:local
npm run start:api
```

Normal runner contains no demo authentication bypass, company email delivery adapter, or corporate MFA integration. It binds to loopback only. No production deployment, recording, or E2EE feature is enabled.

## Architecture
- [Phase 1 design](docs/architecture/phase-1.md)
- [Phase 2 persistence and identity](docs/architecture/phase-2.md)
- [Phase 3 scheduler](docs/architecture/phase-3.md)
- [Phase 4 web workspace](docs/architecture/phase-4.md)
- [Phase 5 self-hosted media](docs/architecture/phase-5.md)
- [Verification](docs/architecture/verification.md)

Private local checkpoint pending GitHub write access. Dependency scans do not establish security or production reliability certification.
