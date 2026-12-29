# Phase 6 — bounded browser-local recording

## Scope

The browser recording pilot is an opt-in **capture of the display surface selected by the host**, not a server-generated meeting archive. It uses the standard browser source chooser and `MediaRecorder`. There is no server upload, persistent storage, automated speech-to-text or cloud/egress recording in this implementation. Self-hosted SFU egress and private encrypted object storage remain options for a future, separately approved production design.

Choose the meeting tab if the intention is to capture the meeting. A window or monitor may expose unrelated confidential content; the host should avoid selecting those surfaces unless the content and audience are authorized. Do not assume the chosen surface is automatically the meeting tab. Audio is requested in the chooser but the browser may supply no audio track. The host's microphone is not separately captured, remote audio may not be captured, and an audio track may be silent. This is not a promise of a fully mixed audio/video recording.

## Ownership and lifecycle

- Room collaboration owns authentication, host authorization and recording consent/state signaling. Only an authorized host with the required, current room consent may initiate the product recording flow. The UI must present an active recording indicator to participants and stop on a withdrawn/invalidated authorization or disconnected room.
- The recorder (`apps/web/src/local-recorder.ts`) never requests a display from a background effect. The host must invoke `prepare()` directly from an explicit user interaction so the browser can present its own source chooser. `prepare()` only opens and validates a display stream. It does **not** start the encoder.
- The integration confirms current server authorization after the chooser returns. Only then may it call `start()`. Preparation expires after 30 seconds; failure to start or a late authorization response must end the room recording state and release the prepared stream.
- `MediaRecorder` records only the selected display stream. Native browser source-end, room disconnect, exit, invalidation and manual stop each end local capture. On normal stop, the display tracks are stopped immediately; the encoder's final data event is collected and a download is made only on finalization. If the encoder fails or doesn't finalize within five seconds, no partial file is exposed.
- There is only one recorder and one browser source chooser per recorder instance. An outstanding native chooser can't be cancelled by JavaScript: cancellation invalidates the pending result, and every track returned later is immediately stopped. A second chooser cannot open until the old promise settles.
- The recorder exposes a current snapshot (capture state, bytes, whether an audio track was supplied, reason, MIME type, timestamps and local URL) and automatic stop transitions. The UI owns coordination of stop messages and must not retain an independent Blob reference. Downloads use the current object URL with the correct extension for the actual MIME type. The integration should stop before exit and warn that leaving/reloading discards the local file; if the product chooses to let users download a final file first, it must keep the room component mounted until that interaction is complete.
- Unmount/disposal and page navigation discard capture and any retained result. Replacing a recording also discards the previous result. URLs are revoked, streams closed, handlers detached, timers cleared and pending stop callers settled. A disposed instance cannot be reused; a cancelled instance can.

## Limits and storage

| Item | Local pilot limit |
| --- | --- |
| Duration | 15 minutes, automatic stop requested at the time limit |
| Retained chunks/file | 128 MiB hard application-level limit, stop requested at 120 MiB to allow final chunk |
| Data chunks | 1-second encoder timeslice requested; actual chunk cadence/size varies by browser |
| Target encoding | 1 Mbps video / 128 kbps audio hints; 720p resolution target and 30 fps maximum requested |
| Download retention | Up to one hour while this room instance remains mounted; discarded on expiry, replacement or exit |
| Format | Supported WebM preferred; browser-native fallback where available |

The 15-minute and one-hour limits are application timers, with elapsed-wall-time checks on data and visibility changes. Background-tab throttling, system suspension and the browser's event loop may delay them. They are not guarantees about physical capture duration or exact erasure while a suspended process cannot run. The hard byte limit is applied before retaining a new chunk. If a late/large chunk exceeds the cap, the whole recording is discarded rather than presenting a potentially corrupted truncated container. Codec options and bitrates are browser hints. Native encoder buffers, a single transient oversized event, Blob construction overhead and the browser's internal memory backing are outside this module's direct control; the app does not guarantee that all recording bytes physically remain in RAM. It creates no persisted application file, localStorage, IndexedDB entry, upload or server media copy. Downloads made by the user outside the application are independent files and are not removed on expiry.

## Security and consent

The product does not start covert recording or synthesize consent. Browser permission, server-side host/room authorization, explicit consent and visible status are separate requirements. Application enforcement applies to its own recording feature only; it cannot technically prevent a participant from using an OS-level recorder or an external device. A client is not a trusted proof that recording took place; server metadata is authorization/coordination, not forensic evidence. Capture never includes a newly acquired microphone stream; select appropriate permission scopes. The organization must approve the recording policy, consent wording, access control and retention before processing real employee data. No claim of legal compliance, secure deletion or impossibility of recording by other means is made.

## Verification

```bash
node --test tests/recording-local.test.mjs
```

The 14 tests use simulated browser capture and MediaRecorder primitives. They verify explicit prepare/start ordering, duplicate-start protection, audio-track absence, source-ended transitions, prepared expiry, late-picker cleanup, disconnect/exit/invalidation, duration and byte caps, finalization, permission/encoder failure handling, disposal, pagehide cleanup, URL revocation and retention expiry. They are not evidence of successful physical or real-browser capture. Required later browser gate: secure context with actual supported source chooser in Chromium/Edge; choose the meeting tab with and without available tab audio, capture an authorized call using separate participant identities, verify participant-visible indication, verify actual downloaded format/audio/image, stop on screen-source end and transient/revoked connection state, and check no lingering shared surface indicator. Exercise denied permission, unsupported browser, host role loss and consent revocation; verify file availability on the agreed exit flow and object URL revocation on replacement, expiry and unmount. Validate actual browser/OS combinations before making a compatibility claim.

Browser references: [getDisplayMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia), [MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder), [stop event ordering](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/stop_event).
