/** Browser primitives are deliberately simulated here. Real capture requires a browser/device test. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserRecorder, MAX_RECORDING_DURATION_MS, MAX_RECORDING_BYTES, RECORDING_RETENTION_MS,
} from "../apps/web/src/local-recorder.ts";

class FakeTrack extends EventTarget {
  readyState = "live";
  stopped = 0;
  stop() { this.stopped++; this.readyState = "ended"; }
  end() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
}
function stream({ audio = true, video = true } = {}) {
  const v = video ? [new FakeTrack()] : [], a = audio ? [new FakeTrack()] : [];
  return { getTracks: () => [...v, ...a], getVideoTracks: () => v, getAudioTracks: () => a, v, a };
}
class FakeMediaRecorder {
  state = "inactive";
  mimeType = "video/webm";
  starts = 0;
  stops = 0;
  ondataavailable = null;
  onstop = null;
  onerror = null;
  start(timeslice) { assert.equal(timeslice, 1000); this.state = "recording"; this.starts++; }
  stop() { this.state = "inactive"; this.stops++; }
  data(data) { this.ondataavailable?.({ data }); }
  finish(data = new Blob(["footer"])) { this.data(data); this.state = "inactive"; this.onstop?.(); }
  fail() { this.onerror?.(new Event("error")); }
}
function fixture(overrides = {}, source = stream()) {
  let clock = 100, nextTimer = 0, nextURL = 0, pickerCalls = 0, lifecycleListener;
  const timers = new Map(), created = [], revoked = [], snapshots = [], recorders = [];
  const platform = {
    supported: () => true,
    getDisplayMedia: async () => { pickerCalls++; return source; },
    createRecorder: (_stream, options) => {
      const recorder = new FakeMediaRecorder(); recorder.options = options;
      recorders.push(recorder); return recorder;
    },
    isTypeSupported: type => type.startsWith("video/webm"),
    createObjectURL: blob => { const url = "blob:fake/" + ++nextURL; created.push({url, size: blob.size}); return url; },
    revokeObjectURL: url => revoked.push(url),
    now: () => clock,
    setTimeout: (callback, ms) => { const id = ++nextTimer; timers.set(id, {callback, due: clock + ms}); return id; },
    clearTimeout: timer => timers.delete(timer),
    subscribeLifecycle: listener => { lifecycleListener = listener; return () => { lifecycleListener = undefined; }; },
    ...overrides,
  };
  const recorder = new BrowserRecorder(s => snapshots.push(s), platform);
  function advance(ms, runTimers = true) {
    const end = clock + ms;
    while (runTimers) {
      const due = [...timers.entries()].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!due) break;
      const [id, timer] = due; clock = Math.max(clock, timer.due); timers.delete(id); timer.callback();
    }
    clock = end;
  }
  return {
    recorder, source, timers, created, revoked, snapshots, recorders, advance,
    fireLifecycle: event => lifecycleListener?.(event), pickerCalls: () => pickerCalls,
  };
}
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const allStopped = s => assert.ok(s.getTracks().every(t => t.readyState === "ended" && t.stopped > 0));

test("display selection happens on prepare, capture encoder only begins after explicit start; stop finalizes and expires", async () => {
  const f = fixture(), r = f.recorder;
  assert.equal(r.start(), false);
  const prepare = r.prepare();
  assert.equal(f.pickerCalls(), 1, "capture picker must be requested synchronously from prepare");
  assert.equal(await prepare, true);
  assert.equal(r.snapshot.state, "prepared");
  assert.equal(f.recorders[0].starts, 0);
  assert.equal(await r.prepare(), false);
  assert.equal(r.start(), true); assert.equal(r.start(), false);
  assert.equal(r.snapshot.hasAudio, true);
  const m = f.recorders[0];
  m.data(new Blob(["header"]));
  const pending = r.stop("manual");
  assert.equal(r.stop("disconnect"), pending, "simultaneous stop callers share finalization");
  assert.equal(r.snapshot.state, "stopping"); assert.equal(m.stops, 1);
  allStopped(f.source);
  m.finish(new Blob(["tail"]));
  const result = await pending;
  assert.equal(await result.blob.text(), "headertail");
  assert.equal(result.reason, "manual");
  assert.equal(result.hasAudio, true);
  assert.equal(result.mimeType, "video/webm");
  assert.equal(r.snapshot.state, "ready");
  assert.equal(r.snapshot.url, result.url);
  assert.equal(r.snapshot.bytes, 10);
  assert.equal(f.created[0].size, 10);
  assert.equal(f.timers.size, 1, "only the retention timer remains");
  f.advance(RECORDING_RETENTION_MS - 1);
  assert.equal(r.snapshot.state, "ready");
  f.advance(1);
  assert.equal(r.snapshot.state, "idle");
  assert.deepEqual(f.revoked, [result.url]);
  assert.equal(f.timers.size, 0);
  r.dispose();
});

test("no supplied audio track is represented as video-only; capture display ending automatically stops", async () => {
  const f = fixture({}, stream({audio:false})), r = f.recorder;
  assert.equal(await r.prepare(), true); assert.equal(r.start(), true);
  assert.equal(r.snapshot.hasAudio, false);
  f.recorders[0].data(new Blob(["video"]));
  f.source.v[0].end();
  assert.equal(r.snapshot.state, "stopping");
  assert.equal(r.snapshot.reason, "capture-ended");
  f.recorders[0].finish();
  assert.equal(r.snapshot.state, "ready");
  assert.equal((await r.stop()).hasAudio, false);
  r.dispose(); allStopped(f.source);
  assert.deepEqual(f.revoked, ["blob:fake/1"]); assert.equal(f.timers.size, 0);
});

test("source ending before authorization and prepared timeout both clear source and reject start", async () => {
  const a = fixture(); await a.recorder.prepare();
  a.source.v[0].end();
  assert.equal(a.recorder.snapshot.state, "error"); assert.equal(a.recorder.snapshot.reason, "capture-ended");
  assert.equal(a.recorder.start(), false); allStopped(a.source); assert.equal(a.timers.size, 0);
  a.recorder.dispose();
  const b = fixture(); await b.recorder.prepare();
  b.advance(30_001, false); // timer throttled; elapsed-time check must still reject stale authorization
  assert.equal(b.recorder.start(), false); assert.equal(b.recorder.snapshot.reason, "invalidated");
  allStopped(b.source); assert.equal(b.timers.size, 0); b.recorder.dispose();
});

test("cancel with a pending display chooser prevents overlap and stops a late-arriving selected stream", async () => {
  const picker = defer(), source = stream(), f = fixture({getDisplayMedia: () => picker.promise}, source);
  const r = f.recorder, pending = r.prepare();
  assert.equal(r.snapshot.state, "preparing");
  assert.equal(await r.prepare(), false);
  r.cancel();
  assert.equal(r.snapshot.state, "idle");
  assert.equal(await r.prepare(), false, "a cancelled but unresolved OS chooser still owns the picker");
  picker.resolve(source);
  assert.equal(await pending, false);
  allStopped(source); assert.equal(f.recorders.length, 0); assert.equal(f.timers.size, 0);
  r.dispose();
});

test("dispose during an open OS chooser stops late-granted tracks and never creates recording", async () => {
  const picker = defer(), source = stream(), f = fixture({getDisplayMedia: () => picker.promise}, source);
  const p = f.recorder.prepare(); f.recorder.dispose();
  picker.resolve(source); assert.equal(await p, false);
  allStopped(source); assert.equal(f.recorders.length, 0); assert.equal(await f.recorder.prepare(), false);
});

test("disconnect/exit/invalidated during preparation each cancel and close capture", async () => {
  for (const reason of ["disconnect", "exit", "invalidated"]) {
    const f = fixture(); await f.recorder.prepare();
    assert.equal(await f.recorder.stop(reason), null); allStopped(f.source);
    assert.equal(f.recorder.snapshot.state, "idle"); assert.equal(f.recorder.snapshot.reason, reason);
    assert.equal(f.recorder.start(), false); assert.equal(f.timers.size, 0);
    f.recorder.dispose();
  }
});

test("duration limit automatically requests stop and completes only a finalized file", async () => {
  const f = fixture(); await f.recorder.prepare(); f.recorder.start();
  f.recorders[0].data(new Blob(["video"]));
  f.advance(MAX_RECORDING_DURATION_MS);
  assert.equal(f.recorder.snapshot.state, "stopping");
  assert.equal(f.recorder.snapshot.reason, "limit");
  f.recorders[0].finish(); allStopped(f.source);
  assert.equal(f.recorder.snapshot.state, "ready");
  f.recorder.dispose();
});

test("capture time deadline is checked on visibility change even if browser timers were delayed", async () => {
  const f = fixture(); await f.recorder.prepare(); f.recorder.start();
  f.advance(MAX_RECORDING_DURATION_MS+1, false);
  f.fireLifecycle("visibilitychange");
  assert.equal(f.recorder.snapshot.state, "stopping"); assert.equal(f.recorder.snapshot.reason, "limit");
  f.recorder.dispose();
  allStopped(f.source); assert.equal(f.timers.size, 0);
});

test("hard byte overflow discards the recording instead of retaining an invalid truncated file", async () => {
  const f = fixture(); await f.recorder.prepare(); f.recorder.start();
  // Synthetic byte count avoids allocating a giant Blob in the fake encoder.
  f.recorders[0].data({size: MAX_RECORDING_BYTES + 1});
  assert.equal(f.recorder.snapshot.state, "error"); assert.equal(f.recorder.snapshot.reason, "limit");
  assert.equal(f.recorder.snapshot.bytes, 0);
  assert.equal(f.created.length, 0); assert.equal(f.timers.size, 0); allStopped(f.source); f.recorder.dispose();
});

test("soft byte threshold requests encoder finalization before the 128 MiB cap", async () => {
  const f = fixture(); await f.recorder.prepare(); f.recorder.start();
  f.recorders[0].data({size: 120 * 1024 * 1024});
  assert.equal(f.recorder.snapshot.state, "stopping"); assert.equal(f.recorder.snapshot.reason, "limit");
  f.recorders[0].data({size: 9 * 1024 * 1024});
  assert.equal(f.recorder.snapshot.state, "error"); assert.equal(f.created.length, 0); allStopped(f.source);
  f.recorder.dispose();
});

test("finalization timeout settles waiting stop callers, releases timers/tracks, and saves no file", async () => {
  const f = fixture(); await f.recorder.prepare(); f.recorder.start();
  const pending = f.recorder.stop();
  f.advance(5_001);
  assert.equal(await pending, null); assert.equal(f.recorder.snapshot.state, "error");
  assert.equal(f.created.length, 0); assert.equal(f.timers.size, 0); allStopped(f.source); f.recorder.dispose();
});

test("permission rejection, unsupported support, missing video, and encoder construction failures release state", async () => {
  const denied = fixture({getDisplayMedia: async () => { throw new DOMException("private OS details", "NotAllowedError"); }});
  assert.equal(await denied.recorder.prepare(), false); assert.match(denied.recorder.snapshot.error, /denied/);
  assert.doesNotMatch(denied.recorder.snapshot.error, /private/); denied.recorder.dispose();
  const unsupported = fixture({supported: () => false});
  assert.equal(await unsupported.recorder.prepare(), false); assert.equal(unsupported.pickerCalls(), 0); unsupported.recorder.dispose();
  const noVideo = fixture({}, stream({video:false}));
  assert.equal(await noVideo.recorder.prepare(), false); allStopped(noVideo.source); noVideo.recorder.dispose();
  const encoder = fixture({createRecorder: () => { throw new Error("encoder unsupported"); }});
  assert.equal(await encoder.recorder.prepare(), false); allStopped(encoder.source); encoder.recorder.dispose();
});

test("encoder errors and component disposal discard data safely", async () => {
  const a = fixture(); await a.recorder.prepare(); a.recorder.start();
  a.recorders[0].data(new Blob(["some data"])); a.recorders[0].fail();
  assert.equal(a.recorder.snapshot.state, "error"); assert.equal(a.recorder.snapshot.bytes, 0);
  assert.equal(a.recorders[0].onstop, null); assert.equal(a.recorders[0].ondataavailable, null);
  assert.equal(a.timers.size, 0); allStopped(a.source); a.recorder.dispose();
  const b = fixture(); await b.recorder.prepare(); b.recorder.start();
  const stopping = b.recorder.stop();
  b.recorder.dispose(); assert.equal(await stopping, null); assert.equal(b.created.length, 0);
  assert.equal(b.timers.size, 0); allStopped(b.source);
});

test("pagehide revokes an available recording and cleans up during active capture", async () => {
  const a = fixture(); await a.recorder.prepare(); a.recorder.start();
  a.recorders[0].data(new Blob(["data"])); const saved = a.recorder.stop(); a.recorders[0].finish();
  const result = await saved; a.fireLifecycle("pagehide");
  assert.equal(a.recorder.snapshot.state, "idle"); assert.deepEqual(a.revoked, [result.url]); assert.equal(a.timers.size, 0);
  a.recorder.dispose();
  const b = fixture(); await b.recorder.prepare(); b.recorder.start(); b.fireLifecycle("pagehide");
  assert.equal(b.recorder.snapshot.state, "idle"); allStopped(b.source); assert.equal(b.created.length, 0);
  assert.equal(b.timers.size, 0); b.recorder.dispose();
});
