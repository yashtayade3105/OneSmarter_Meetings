# Phase 4 — SILVERLINE web workspace (v0.4)

## Scope
A responsive React/TypeScript/Vite control-plane client, served at the same origin as the existing NestJS API. It is not a video conferencing media engine. Design follows the approved SILVERLINE light/silver and red palette; original Connect mark, not a clone of another meeting product. No external font, image, tracking or UI service.

## Modules
- `apps/web/src/api.ts`: typed same-origin API client, credentials managed by browser, CSRF header only on JSON mutations, safe error mapping.
- `apps/web/src/dates.ts`: IST calendar day/month boundaries, formatting, recurrence input default.
- `apps/web/src/components.tsx`: accessible dialog, schedule form, meetings and calendar, host-scoped invitation and waiting-room controls.
- `apps/web/src/devices.tsx`: explicit opt-in camera/mic/screen local preview, microphone meter, low-level speaker test tone; local tracks stopped and audio contexts closed on exit; no recording/upload.
- `apps/web/src/main.tsx`: login, workspace shell, overview, list, calendar, device readiness, account settings and sign-out.
- `apps/web/src/styles.css`: responsive SILVERLINE visual system.
- `GET /v1/directory`: active same-tenant employee IDs and roles, host-only, no email values, bounded 500 result limit.
- `scripts/demo-local.mjs`: isolated loopback-only synthetic showcase; separate temporary PostgreSQL and temporary self-signed certificate, random single-use demo entry codes, never accepts DATABASE_URL. It is not part of the normal API runtime. It simulates MFA assurance only for synthetic test identities.

## Security and integration
No browser token storage, no cross-origin API calls, no user-controlled API URL, no public sign-up, no exposure of media admission routes to unauthenticated visitors. The normal API runner serves compiled static assets only for root/assets and retains all existing PostgreSQL authorization and scheduling checks. Helmet CSP and Permissions-Policy restrict device permissions and network destinations to the same origin. UI role visibility improves ergonomics but server authorization remains authoritative. Browser download uses the authenticated calendar endpoint; no external calendar sync is implied. Data is queried for the selected month, plus next 60 days for the agenda. Capacity target is 2 concurrent rooms, 13 people per room; actual media performance not measured.

## Local preview
Use Node 24, npm, OpenSSL and a non-root Linux/WSL development environment. Build the application; run `npm run demo:local`. It starts HTTPS on 127.0.0.1:8443, creates synthetic employees and schedules in a temporary database, prints two one-time entry codes for host and employee and provides a local demo URL. Use a different private browser profile for each role. The local certificate is self-signed; only use this test certificate for the exact loopback endpoint, never on a public site. Stop with Ctrl+C. No organization credentials or production data. The test adapter prints only synthetic email tokens to the demo terminal.

## Verification
`npm run check` compiles both projects, builds web assets, and runs domain, palette, database and HTTP integration tests.
`npx playwright install chromium` then `npm run test:browser` launches a fresh isolated HTTPS demo and tests real browser/API/DB integration. The browser test uses fake camera/microphone input and a synthetic screen capture, not real devices; actual speaker audibility is a human check. Optional SCREENSHOT_DIR captures synthetic screenshots. CHROMIUM_PATH can select an installed Chromium executable; BROWSER_NO_SANDBOX=1 is strictly for constrained test environments, not general use.
No actual SFU, TURN, calling, recording, live email delivery, corporate MFA provider, production deployment or capacity load test. The normal local runner requires an HTTPS proxy with correctly configured APP_ORIGIN; do not expose its HTTP listener publicly.
