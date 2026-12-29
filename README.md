# OneSmarter Connect — foundation 0.3

**SILVERLINE** | Architecture, PostgreSQL, identity, scheduling and versioned NestJS control-plane API.
Initial target: 2 live rooms, 13 people each (1 host + 12 employees). Actual media capacity is not yet verified.

## Verification

Node.js 24, non-root development environment, local loopback support and development-only embedded PostgreSQL distribution.

```sh
npm ci --ignore-scripts
npm run check
```

Strict TypeScript, compiled NestJS API and unit/integration suite. The temporary PostgreSQL test database has randomized credentials; it is cleaned up after use. Tests include HTTP endpoints and synthetic email/session fixtures; there is no test bypass in the application. No production data or service is contacted.

## Optional local API runner

Set DATABASE_URL for a dedicated local PostgreSQL development database and APP_ORIGIN to the exact planned HTTPS application origin. Configure API_PORT (default 8080) if desired.

```sh
npm run build
npm run migrate:local
npm run start:api
```

The runner binds only to 127.0.0.1; no live identity-provider or email delivery adapter is installed. Health is available at /v1/health, but real employee sign-in, actual media rooms, public hosting and the frontend are intentionally not enabled. Never use a production database in this runner. Browser secure cookies require HTTPS; integration tests verify headers over local HTTP and are not a browser sign-in demonstration.

## Documentation

- [System design](docs/architecture/phase-1.md)
- [Database and identity](docs/architecture/phase-2.md)
- [API, recurrence and waiting-room contracts](docs/architecture/phase-3.md)
- [Verification](docs/architecture/verification.md)

This is a private local development checkpoint pending scoped repository write permission. Never commit real employee data, private links, passwords or operational configuration. Third-party dependency audit is not independent security certification.
