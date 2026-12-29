# Security policy

OneSmarter Connect v0.6 is an engineering preview. It is not certified for production use.

## Report a vulnerability

Use the repository owner's private security reporting channel (GitHub private vulnerability reporting if enabled). If unavailable, contact the authorized company maintainer privately. Do not publish employee details, tokens, credentials, exploit payloads or recordings in public issues.

## Handling

- Report affected version, impact and minimal synthetic reproduction.
- Maintain private discussion until remediation has been reviewed.
- Rotate exposed credentials immediately; do not rely on deleting a Git commit.
- Test role, tenant, seat and recording-consent boundaries before release.

## Deployment boundary

Do not expose the local demo, its synthetic login, local certificates, test databases or SFU keys publicly. The live service requires corporate identity/MFA, secured TLS and TURN, rate limiting, monitoring, backup and restore tests, a reviewed retention policy and independent security review.

A passing automated test suite or dependency scan is not a security guarantee. See the [release checklist](docs/operations/release-checklist.md).
