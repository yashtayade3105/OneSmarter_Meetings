# OneSmarter Connect — workspace 0.4

**SILVERLINE** | Private employee meeting workspace. React + TypeScript + Vite, NestJS, PostgreSQL. Target: two concurrent meetings with 1 host + 12 employees each. Media performance not yet verified.

## Quick local showcase (synthetic)
Node.js 24, npm, OpenSSL, non-root Linux/WSL and local loopback support.

```sh
npm ci --ignore-scripts
npm run check
npm run demo:local
```

Open the exact local HTTPS demo URL printed in the terminal and use its one-time demo code. It uses a temporary database, a self-signed local certificate and synthetic accounts; never enter real company credentials. Stop with Ctrl+C. No paid service or real company account needed. Do not use the demo as a production server. It intentionally refuses DATABASE_URL.

## Browser verification

```sh
npx playwright install chromium
npm run test:browser
```

The test starts its own fresh local HTTPS demo and validates scheduling, invitations, waiting-room rejection, calendar download, device cleanup, responsive navigation and authentication. Local fake devices/synthetic data only.

## Normal local API and web runner
Set DATABASE_URL to a dedicated local development database and APP_ORIGIN to the exact HTTPS application origin. Configure API_PORT (default 8080) if desired. A trusted local HTTPS reverse proxy is required for browser access and Secure cookies; the API binds only to 127.0.0.1.

```sh
npm run build
npm run migrate:local
npm run start:api
```

The compiled web is served at the same origin. The normal runner has **no demo authentication bypass**, real email adapter, corporate MFA integration, or media engine. No real employee data, credentials, or production config in the repo.

## Architecture
- [Phase 1 system design](docs/architecture/phase-1.md)
- [Phase 2 persistence and identity](docs/architecture/phase-2.md)
- [Phase 3 API and scheduler](docs/architecture/phase-3.md)
- [Phase 4 SILVERLINE workspace](docs/architecture/phase-4.md)
- [Verification](docs/architecture/verification.md)

Private local checkpoint pending GitHub write access. Dependency audit results do not establish independent security certification.
