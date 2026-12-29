# OneSmarter Connect — foundation 0.1

**SILVERLINE** | Engineering baseline, not a deployable meeting application.

This standalone foundation contains the reviewed architecture draft, a strict TypeScript domain contract and pure meeting admission/lifecycle rules, and SILVERLINE color tokens with contrast tests. Target: two rooms, 1 host + 12 employees per room (26 total). Actual capacity is unmeasured.

## Run tests

Node.js 24 is required. Domain tests have no runtime dependencies:

```sh
npm test
```

For type checking, install the pinned development compiler from the official package registry:

```sh
npm ci --ignore-scripts
npm run check
```

The lockfile pins TypeScript with package integrity metadata. The real meeting UI, dependencies and CI deployment will be added in later phases.

## Scope and limitations

- Domain rules are **pure**, not a storage layer, authentication service or API.
- Host and employee principals must come from a future trusted identity adapter.
- In-memory state transitions are NOT evidence of distributed/atomic admission.
- Actual video, screen sharing, recording, backend/database, web UI, auth and media infrastructure are not implemented yet.
- No paid hosting or production credentials have been provisioned.
- See [architecture](docs/architecture/phase-1.md) and [ADR](docs/adr/0001-foundation.md).

## Engineering boundaries

Use company-approved git ownership and private repository access. Never commit secrets, production configuration, employee records, private meeting links, recordings or internal data. Keep synthetic tests only. No deployment or production claims until verified.
