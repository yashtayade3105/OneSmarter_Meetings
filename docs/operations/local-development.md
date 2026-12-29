# Local development

Use Node.js 24 and a non-root Linux x86-64 account (WSL is suitable for a local pilot). Install OpenSSL and use a dedicated shell.

Run `npm ci --ignore-scripts`, then `npm run check`. For the synthetic demo, unset DATABASE_URL and run `npm run demo:local`. Open the printed loopback HTTPS endpoint and use the temporary host/employee/admin entry codes. Never use real company credentials. Separate browser profiles isolate sessions.

Run the browser tests after `npx playwright install chromium`. CI uses the Playwright-managed browser. Restricted environments can point CHROMIUM_PATH to an approved browser binary; keep the browser sandbox enabled on ordinary machines.

For self-hosted media, run the pinned installer and set LIVEKIT_TEST_BINARY to its verified executable. See Phase 5 for exact network expectations. On startup failure, diagnose local permissions/network configuration; never substitute a simulated successful media call.

For persistent development, export the example variables with your own local credentials, build, apply SQL migrations using `npm run migrate:local`, and run `npm run start:api` behind a trusted local TLS proxy. The normal runner cannot send production email and has no demo login bypass. Do not point it at production.

Generated databases, media, certificates, secrets, binaries and test output must remain untracked.
