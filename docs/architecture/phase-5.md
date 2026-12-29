# Phase 5 — self-hosted media integration (v0.5)

## Scope and status
The TypeScript control plane now integrates an **official LiveKit open-source SFU** through pinned server SDK 2.21.0 and browser SDK 2.26.3. The reference server is **LiveKit 1.14.1**. There is no LiveKit Cloud account, payment, hosted video provider, or real company identity configured. Application-owned authentication, scheduling, invitation, seat assignment, and room authorization remain in PostgreSQL.

The media integration and browser controls are implementation-ready for a local real-SFU pilot, **not certified for production**. An official SHA-256-verified Linux x86_64 SFU binary was downloaded and invoked in the development sandbox, but its process cannot enumerate network routes: `netlinkrib: operation not permitted`. The real-media browser suite therefore cannot reach the join phase in that environment. No claim of successful audio/video transport, measured 26-person capacity, TURN fallback, or recovery under network impairment is made. An explicit real-media suite is included for a normal network-capable Linux/WSL machine.

## Components
- `packages/media/src/provider.ts`: administrative calls via genuine SDK with bounded timeouts; strict local server URL configuration; 13-person capacity; short-lived, room-scoped JWTs with only camera/mic/screen share publishing and subscription; no participant room-admin, creation, recording or data-publishing grants.
- `packages/media/src/coordinator.ts`: durable room lifecycle and per-seat media authorizations, provider verification, reconciling expired/disabled/ending rooms and revoking unauthorized connected identities.
- `database/migrations/004_media_access.sql`: digest-bound last media-authorizing session, linked to actual admitted seat. Never stores media JWT or raw session.
- `apps/web/src/live-room.tsx`: lazy-loaded genuine LiveKit client; media permissions opt-in, track attach/detach, camera-off fallback avatar, audio playback permission, screen-share presentation and fullscreen, SDK reconnect state and reported connection quality, host waiting-room controls, local leave versus end for everyone.
- `infra/livekit/livekit.local.example.yaml`: local-only bind, no committed secret, auto-create disabled, max 13, token-revocation enabled.
- `scripts/install-livekit-local.sh`: user-run pinned official Linux/amd64 release and SHA-256 validation.
- `scripts/demo-local.mjs`: optional test-only local SFU process with random keys and isolated PostgreSQL; TLS terminates at loopback demo proxy; only RTC signaling paths forwarded to SFU, application cookies stripped. No production login bypass added.

## Lifecycle and failure semantics
1. Host schedules an occurrence. The actual SFU room can be started from 15 minutes before its scheduled start until its end.
2. Existing reservation transaction allocates one of two organization slots. It commits before remote provisioning. External creation/verification failure leaves the reservation in `starting`, blocking oversubscription.
3. With organization lock and revalidated session/role, explicitly create/verify the deterministic tenant-derived SFU room and its 13-person provider limit, then commit `active`. Only trusted server code performs lifecycle transitions. A previously active but missing room is never recreated.
4. An invited person must request waiting room access and host admission must allocate one of twelve employee seats. The token endpoint revalidates active role/session, occurrence window, actual seat, active room and provider room capacity. Participant identity is derived from tenant+employee IDs. JWT lifetime is capped at 60 seconds and also by session/occurrence expiry; issued only in a no-store authenticated response.
5. An end request commits `ending` before any SFU deletion, blocking new credentials. Only after provider absence is verified does PostgreSQL release the slot. Ambiguous failure retains the slot; host retry or reconciliation can finish it. A room is not reusable.
6. The reconciliation timer (15 seconds nominal) retires expired, demoted-host, missing or mismatched rooms, and disconnects connected media identities whose last authorizing active session or employee has become invalid. It uses bounded best-effort SFU calls. Polling and network delays mean this is not instantaneous revocation. A short-lived token and provider-configured token revocation mitigate rejoining. No exact real transport or token revocation timing certification yet.

## Operational and security constraints
- **Required provider settings**: room auto-create disabled, 13 capacity, token revocation enabled; the supplied pinned reference configuration sets these. Do not run the provider in insecure `--dev` mode for deployment. Keep SFU administration private; do not expose Twirp admin traffic at the browser-facing reverse proxy. A misconfigured server is not rendered secure by the UI. Operator configuration adherence and replay testing are production gates.
- JWTs are scoped to a single room, credentials remain in browser/SFU SDK memory, no LocalStorage, URL parameters generated by application or code logging. LiveKit signaling protocol itself carries the participant credential; configure proxy URL redaction, no request-body logs, encrypted WSS and properly trusted certificates. A single identity per employee means duplicate browser joins can displace prior connection.
- WebRTC encrypted transport is not end-to-end encryption from one employee to another. An SFU processes media, so no E2EE/zero-access claim. No recording or chat in Phase 5.
- Single-instance API and SFU pilot only, local engineering runner loopback bind. Session-digest per-credential rate control with bounded shared-IP aggregate replaces the previous single-proxy bucket; 26 synthetic identities were tested against API polling separately. No production distributed DoS defense. Per-IP auth budget remains intentionally conservative and deployment must configure trusted ingress properly, never trust arbitrary X-Forwarded-For.
- SFU network needs WSS termination and actual RTC UDP/TCP reachability (normal deployments use 7880 internal signaling, 7881 RTC TCP, 7882 UDP mux or a configured UDP range). TURN, public host, DNS, firewall, observability, backups, production MFA/SSO and performance certification need a separately reviewed deployment. Open-source software has no mandatory cloud license fee, not free unlimited infrastructure.
- LiveKit SDK lazy chunk is larger than Vite's default 500 kB warning threshold (approximately 582 kB before compression); it is loaded only when entering the call room. Production asset budget/real network testing remain pending.

## Run on a normal Linux / WSL machine
Node 24, npm, OpenSSL, curl, tar, SHA-256 utilities, normal local networking and non-root account.

```bash
npm ci --ignore-scripts
npm run check
bash scripts/install-livekit-local.sh
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run demo:local
```

Open the exact local HTTPS URL printed in the terminal, using the one-time host and employee codes in different browser profiles. A temporary self-signed certificate is expected only for the exact isolated local endpoint. For real office use, do not bypass TLS warnings; install a trusted certificate and configure reviewed network exposure. This runner creates temporary synthetic data; no production credentials or database. Stop with Ctrl+C.

## Acceptance tests
```bash
npx playwright install chromium
npm run test:browser
LIVEKIT_TEST_BINARY="$PWD/.tools/livekit/livekit-server" npm run test:browser:media
```

The latter requires the actual server binary and successful network initialization; it fails explicitly rather than falling back to fake media. It tests two browser identities, real SFU exchange of fake-device audio/video tracks, camera-off frame clearing, synthetic screen share with fullscreen, and end-for-all disconnection. No claim of real physical-device sound quality. For 26 participants, next validate two independent rooms of 13 full audio/video clients, overlapping starts, room isolation, RTT/loss/bitrate, memory/CPU/egress, TURN and failure/recovery over representative office and remote networks. Test replay after end, provider restart, revocation/disable, and process crash before production.

Reference documentation: [Self-hosting](https://docs.livekit.io/transport/self-hosting/), [ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/), [room service API](https://docs.livekit.io/reference/other/roomservice-api/), [access grants](https://docs.livekit.io/frontends/reference/tokens-grants/), [pinned config sample](https://github.com/livekit/livekit/blob/v1.14.1/config-sample.yaml).
