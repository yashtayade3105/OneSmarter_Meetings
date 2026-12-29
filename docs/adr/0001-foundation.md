# ADR-0001 — Architecture-first foundation

Status: Proposed implementation foundation; owner has selected SILVERLINE and confirmed 13 seats per room.

Decision: Use standalone TypeScript domain contracts and pure deterministic meeting transitions first, with no public routes or media credentials. Next.js/NestJS, PostgreSQL and self-hosted LiveKit are proposed next adapters. A room uses one slot from reservation until media termination is verified. Initial limit is two rooms with one host plus 12 employees each.

Consequences: Model tests can validate individual and sequential business rules without needing a network or third-party provider. They cannot establish database concurrency safety, browser/media reliability, or security certification. Production requires database atomic transactions, admission and reconciliation, approved identity, authorization, verified provider events, recording policies and deployment review.

Identity: Company provider is unknown; design invite-only employee access, never public signup, and decide authentication before shipping security-sensitive routes.
