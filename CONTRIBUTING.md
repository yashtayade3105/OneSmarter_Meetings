# Contributing

Use a dedicated feature branch and a focused pull request. Keep the application independent from production secrets and real employee data.

## Workflow

1. Read the relevant architecture decision and application contracts.
2. Add the smallest coherent change at the correct package boundary.
3. Add regression tests for authorization, failure and concurrency when applicable.
4. Run `npm run check`, the relevant browser suites, and the dependency audit.
5. Describe the behavior, risks, rollout and test evidence in the pull request.
6. Request a reviewer for authentication, admission, record retention or schema changes.

## Commit messages

Use short imperative English phrases, for example:

- Add meeting invitation validation
- Enforce room seat limits
- Fix camera state after disabling video
- Test recording consent withdrawal
- Document local media setup

Do not add empty commits, backdate changes, or split generated lockfiles from their dependency change. Never rewrite a shared branch without the owner's agreement.

## Code standards

Keep transport, domain rules, persistence and UI separate. Prefer typed contracts, bounded inputs and explicit error handling. Preserve published SQL migration checksums; add a new numbered migration for schema changes. Use synthetic fixtures only. Production-facing changes require a review and a rollback plan.
