# Production release checklist

The engineering preview must not be treated as production-ready until the following are independently verified.

## Code and data

- [ ] Strict typecheck, build, integration and browser regression pass on the release commit.
- [ ] Dependency and secret scans reviewed; independent security assessment.
- [ ] Migration dry run, database least privilege, backup and restore verified.
- [ ] Corporate identity, email delivery, MFA/SSO, employee deprovisioning and session revocation tested.
- [ ] Review rate limits, audit retention, CSRF/origin checks and tenant isolation.

## Real media

- [ ] Actual SFU browser suite passes, including audio, camera and desktop sharing.
- [ ] Two simultaneous 13-seat rooms tested with real media across networks.
- [ ] Confirm TURN fallback, TLS, UDP reachability and reconnect behavior.
- [ ] Record latency, bitrate, packet loss, reconnect rate and server resource usage.
- [ ] Validate mute, disconnect, consent withdrawal, recorder limits and actual downloads.
- [ ] Review supported OS/browser/device matrix and recording privacy requirements.

## Operational approval

- [ ] Protected repository, approved reviewers and least-privilege deployment credentials.
- [ ] Capacity and hosting cost approval; deployment, rollback and disaster recovery plan.
- [ ] Monitoring, alerts, incident response ownership and privacy/retention sign-off.
- [ ] Director/IT approval before enrolling company employees.

The restricted development environment denied SFU route enumeration; this is an open release blocker, not a successful media test.
