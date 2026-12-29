/**
 * Explicit, local-only display recording. The room integration owns host authorization
 * and consent; this module owns the browser capture lifecycle, never an upload.
 */
export const MAX_RECORDING_DURATION_MS = 15 * 60_000;
export const MAX_RECORDING_BYTES = 128 * 1024 * 1024;
export const RECORDING_RETENTION_MS = 60 * 60_000;
const STOP_AT_BYTES = 120 * 1024 * 1024; // leave room for the final encoder chunk
const PREPARED_TIMEOUT_MS = 30_000;
const FINALIZE_TIMEOUT_MS = 5_000;
const TIMESLICE_MS = 1_000;

export type RecordingStopReason =
  | "manual" | "capture-ended" | "limit" | "disconnect" | "exit" | "invalidated" | "error";
export type RecordingState = "idle" | "preparing" | "prepared" | "recording" | "stopping" | "ready" | "error";

export interface RecordingSnapshot {
  state: RecordingState;
  /** A live audio track was supplied at start; silence or incomplete audio remains possible. */
  hasAudio: boolean;
  bytes: number;
  startedAt: number | null;
  expiresAt: number | null;
  url: string | null;
  mimeType: string | null;
  reason: RecordingStopReason | null;
  error: string | null;
}

export interface RecordingResult {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly hasAudio: boolean;
  readonly url: string;
  readonly expiresAt: number;
  readonly reason: RecordingStopReason;
}

type Timer = ReturnType<typeof globalThis.setTimeout>;

/** Injected in unit tests only; the default uses the actual browser primitives. */
export interface RecorderPlatform {
  supported(): boolean;
  getDisplayMedia(): Promise<MediaStream>;
  createRecorder(stream: MediaStream, options: MediaRecorderOptions): MediaRecorder;
  isTypeSupported(mimeType: string): boolean;
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): Timer;
  clearTimeout(timer: Timer): void;
  subscribeLifecycle?(listener: (event: "pagehide" | "visibilitychange") => void): () => void;
}

const empty = (): RecordingSnapshot => ({
  state: "idle", hasAudio: false, bytes: 0, startedAt: null, expiresAt: null,
  url: null, mimeType: null, reason: null, error: null,
});

export function supportsLocalRecording(): boolean {
  return typeof window !== "undefined" && window.isSecureContext
    && typeof navigator.mediaDevices?.getDisplayMedia === "function"
    && typeof MediaRecorder !== "undefined" && typeof URL.createObjectURL === "function";
}

function browserPlatform(): RecorderPlatform {
  return {
    supported: supportsLocalRecording,
    // Call directly in a user gesture; no silent permissions, microphone capture, or source selection.
    getDisplayMedia: () => navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 30 } },
      audio: true,
    }),
    createRecorder: (stream, options) => new MediaRecorder(stream, options),
    isTypeSupported: mime => MediaRecorder.isTypeSupported(mime),
    createObjectURL: blob => URL.createObjectURL(blob),
    revokeObjectURL: url => URL.revokeObjectURL(url),
    now: () => Date.now(),
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: timer => globalThis.clearTimeout(timer),
    subscribeLifecycle: listener => {
      if (typeof window === "undefined" || typeof document === "undefined") return () => {};
      const pagehide = () => listener("pagehide");
      const visibility = () => listener("visibilitychange");
      window.addEventListener("pagehide", pagehide);
      document.addEventListener("visibilitychange", visibility);
      return () => {
        window.removeEventListener("pagehide", pagehide);
        document.removeEventListener("visibilitychange", visibility);
      };
    },
  };
}

function stopTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch { /* One failed track must not prevent cleanup of others. */ }
  }
}

function captureError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return "No recording source was selected, or screen capture permission was denied.";
  if (name === "InvalidStateError") return "Screen capture must be requested by clicking the recording control in an active browser tab.";
  if (name === "NotReadableError" || name === "NotFoundError") return "The selected display could not be captured.";
  return "The browser could not prepare the local recording.";
}

export class BrowserRecorder {
  #platform: RecorderPlatform;
  #onChange: (snapshot: RecordingSnapshot) => void;
  #snapshot = empty();
  #generation = 0;
  #disposed = false;
  #pickerPending = false;
  #stream: MediaStream | null = null;
  #recorder: MediaRecorder | null = null;
  #videoTrack: MediaStreamTrack | null = null;
  #trackEnded: (() => void) | null = null;
  #chunks: Blob[] = [];
  #bytes = 0;
  #preparedAt: number | null = null;
  #captureTimer: Timer | undefined;
  #finalizeTimer: Timer | undefined;
  #expiryTimer: Timer | undefined;
  #result: RecordingResult | null = null;
  #stopPromise: Promise<RecordingResult | null> | null = null;
  #resolveStop: ((result: RecordingResult | null) => void) | null = null;
  #unsubscribe: (() => void) | undefined;

  constructor(onChange: (snapshot: RecordingSnapshot) => void = () => {}, platform: RecorderPlatform = browserPlatform()) {
    this.#onChange = onChange;
    this.#platform = platform;
    this.#unsubscribe = platform.subscribeLifecycle?.(event => {
      if (event === "pagehide") {
        // A navigated-away or BFCache'd document must not retain a capture or Blob.
        this.cancel();
      } else {
        this.#checkDeadlines();
      }
    });
  }

  get snapshot(): RecordingSnapshot { return { ...this.#snapshot }; }

  /**
   * Must be called directly from a user's click after the room consent UI is satisfied.
   * The browser shows its own source chooser. No MediaRecorder is started here.
   */
  async prepare(): Promise<boolean> {
    if (this.#disposed || this.#pickerPending || !["idle", "ready", "error"].includes(this.#snapshot.state)) return false;
    this.#clearResult();
    const generation = ++this.#generation;
    if (!this.#platform.supported()) {
      this.#fail("Local recording requires a secure browser with screen capture and MediaRecorder support.");
      return false;
    }
    this.#pickerPending = true;
    this.#publish({ ...empty(), state: "preparing" });
    try {
      if (!this.#valid(generation)) return false;
      const stream = await this.#platform.getDisplayMedia();
      if (!this.#valid(generation)) {
        // getDisplayMedia cannot be aborted while its chooser is open.
        stopTracks(stream);
        return false;
      }
      this.#stream = stream;
      const video = stream.getVideoTracks().find(t => t.readyState === "live");
      if (!video) {
        this.#fail("The selected source did not provide a live video track.", "capture-ended");
        return false;
      }
      this.#videoTrack = video;
      this.#trackEnded = () => {
        if (!this.#valid(generation)) return;
        if (this.#snapshot.state === "prepared") this.#fail("Screen capture ended before recording began.", "capture-ended");
        else if (this.#snapshot.state === "recording") void this.stop("capture-ended");
      };
      video.addEventListener("ended", this.#trackEnded, { once: true });
      const options: MediaRecorderOptions = { videoBitsPerSecond: 1_000_000, audioBitsPerSecond: 128_000 };
      // Prefer webm when supported, but let the browser choose its native format otherwise.
      const hasAudio = stream.getAudioTracks().some(t => t.readyState === "live");
      const candidates = hasAudio
        ? ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
        : ["video/webm;codecs=vp8", "video/webm", "video/mp4"];
      const mime = candidates.find(type => this.#platform.isTypeSupported(type));
      if (mime) options.mimeType = mime;
      this.#recorder = this.#platform.createRecorder(stream, options);
      this.#preparedAt = this.#platform.now();
      this.#captureTimer = this.#platform.setTimeout(() => {
        if (this.#valid(generation) && this.#snapshot.state === "prepared") {
          this.#fail("Recording approval took too long. Select a source again.", "invalidated");
        }
      }, PREPARED_TIMEOUT_MS);
      this.#publish({ state: "prepared", hasAudio, mimeType: this.#recorder.mimeType || mime || null });
      return this.#valid(generation) && this.#snapshot.state === "prepared";
    } catch (error) {
      if (this.#valid(generation)) this.#fail(captureError(error));
      return false;
    } finally {
      this.#pickerPending = false;
    }
  }

  /** Starts only after the caller has obtained current host/room recording authorization. */
  start(): boolean {
    const recorder = this.#recorder;
    if (this.#disposed || this.#snapshot.state !== "prepared" || !recorder || !this.#stream) return false;
    if (this.#preparedAt === null || this.#platform.now() - this.#preparedAt >= PREPARED_TIMEOUT_MS) {
      this.#fail("Recording approval took too long. Select a source again.", "invalidated");
      return false;
    }
    if (this.#videoTrack?.readyState !== "live") {
      this.#fail("Screen capture ended before recording began.", "capture-ended");
      return false;
    }
    const generation = this.#generation;
    this.#clearCaptureTimer();
    this.#preparedAt = null;
    this.#chunks = [];
    this.#bytes = 0;
    recorder.ondataavailable = event => {
      if (this.#valid(generation)) this.#onData(event.data);
    };
    recorder.onstop = () => {
      if (this.#valid(generation)) this.#finalize();
    };
    recorder.onerror = () => {
      if (this.#valid(generation)) this.#fail("The recording encoder failed. No incomplete file was retained.");
    };
    try {
      const startedAt = this.#platform.now();
      const hasAudio = this.#stream.getAudioTracks().some(t => t.readyState === "live");
      recorder.start(TIMESLICE_MS);
      this.#captureTimer = this.#platform.setTimeout(() => {
        if (this.#valid(generation)) void this.stop("limit");
      }, MAX_RECORDING_DURATION_MS);
      this.#publish({ state: "recording", startedAt, hasAudio });
      return this.#valid(generation) && this.snapshot.state === "recording";
    } catch {
      this.#fail("The browser could not start the recording encoder.");
      return false;
    }
  }

  /**
   * Idempotent while finalizing. Pending/prepared capture is cancelled without a file.
   * Stops display tracks immediately; the encoder's last data/stop events can finish afterward.
   */
  stop(reason: RecordingStopReason = "manual"): Promise<RecordingResult | null> {
    if (this.#snapshot.state === "stopping" && this.#stopPromise) return this.#stopPromise;
    if (this.#snapshot.state === "ready") {
      this.#checkDeadlines();
      return Promise.resolve(this.#result);
    }
    if (this.#snapshot.state === "preparing" || this.#snapshot.state === "prepared") {
      this.#discard(reason);
      return Promise.resolve(null);
    }
    if (this.#snapshot.state !== "recording" || !this.#recorder) return Promise.resolve(null);
    const generation = this.#generation;
    const promise = new Promise<RecordingResult | null>(resolve => { this.#resolveStop = resolve; });
    this.#stopPromise = promise;
    this.#clearCaptureTimer();
    this.#publish({ state: "stopping", reason });
    if (!this.#valid(generation)) return promise;
    try {
      // An automatically stopped recorder may have an outstanding final data/stop event.
      if (this.#recorder.state !== "inactive") this.#recorder.stop();
      this.#detachAndStopStream();
      if (this.#valid(generation) && this.snapshot.state === "stopping") {
        this.#finalizeTimer = this.#platform.setTimeout(() => {
          if (this.#valid(generation)) this.#fail("The recording could not be finalized. No incomplete file was retained.");
        }, FINALIZE_TIMEOUT_MS);
      }
    } catch {
      this.#fail("The recording could not be stopped safely. No incomplete file was retained.");
    }
    return promise;
  }

  /** Discards any recording and revokes its URL, including pending source selection. */
  cancel(): void { if (!this.#disposed) this.#discard(null); }

  /** Called on unmount; pending picker results will be stopped when the browser returns them. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#onChange = () => {};
    this.#discard(null);
  }

  #publish(patch: Partial<RecordingSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    if (!this.#disposed) {
      // A consumer callback must never compromise cleanup of sensitive capture streams.
      try { this.#onChange(this.snapshot); } catch { /* UI is a separate concern. */ }
    }
  }

  #valid(generation: number): boolean { return !this.#disposed && generation === this.#generation; }

  #onData(chunk: Blob): void {
    if (!["recording", "stopping"].includes(this.#snapshot.state) || chunk.size === 0) return;
    if (this.#bytes + chunk.size > MAX_RECORDING_BYTES) {
      // Truncating an encoded container can corrupt the file. Do not keep a partial recording.
      this.#fail("The recording exceeded its 128 MiB memory limit and was discarded.", "limit");
      return;
    }
    this.#chunks.push(chunk);
    this.#bytes += chunk.size;
    this.#publish({ bytes: this.#bytes });
    if (this.#snapshot.state === "recording" && this.#bytes >= STOP_AT_BYTES) void this.stop("limit");
    this.#checkDeadlines();
  }

  #finalize(): void {
    if (!["recording", "stopping"].includes(this.#snapshot.state)) return;
    const mimeType = this.#recorder?.mimeType || this.#snapshot.mimeType || this.#chunks[0]?.type;
    if (!mimeType || !this.#bytes || this.#bytes > MAX_RECORDING_BYTES) {
      this.#fail("No complete recording was produced.");
      return;
    }
    const reason = this.#snapshot.reason ?? "capture-ended";
    const hasAudio = this.#snapshot.hasAudio;
    try {
      const blob = new Blob(this.#chunks, { type: mimeType });
      if (blob.size > MAX_RECORDING_BYTES) throw new Error("Recording limit");
      this.#releaseCapture();
      this.#clearResult();
      const url = this.#platform.createObjectURL(blob);
      const expiresAt = this.#platform.now() + RECORDING_RETENTION_MS;
      const result: RecordingResult = { blob, mimeType, hasAudio, url, expiresAt, reason };
      this.#result = result;
      this.#expiryTimer = this.#platform.setTimeout(() => this.#expire(), RECORDING_RETENTION_MS);
      const resolve = this.#takeStopResolver();
      this.#publish({ state: "ready", bytes: blob.size, url, mimeType, hasAudio, expiresAt, reason, error: null });
      resolve?.(result);
    } catch {
      this.#fail("The browser could not create a downloadable local recording.");
    }
  }

  #takeStopResolver(): ((result: RecordingResult | null) => void) | null {
    const resolve = this.#resolveStop;
    this.#resolveStop = null;
    this.#stopPromise = null;
    return resolve;
  }

  #checkDeadlines(): void {
    const { state, startedAt, expiresAt } = this.#snapshot;
    const now = this.#platform.now();
    if (state === "ready" && expiresAt !== null && now >= expiresAt) this.#expire();
    else if (state === "prepared" && this.#preparedAt !== null && now - this.#preparedAt >= PREPARED_TIMEOUT_MS) {
      this.#fail("Recording approval took too long. Select a source again.", "invalidated");
    }
    else if (state === "recording" && startedAt !== null && now - startedAt >= MAX_RECORDING_DURATION_MS) void this.stop("limit");
  }

  #expire(): void {
    if (this.#snapshot.state !== "ready") return;
    this.#clearResult();
    this.#publish(empty());
  }

  #detachAndStopStream(): void {
    if (this.#videoTrack && this.#trackEnded) this.#videoTrack.removeEventListener("ended", this.#trackEnded);
    this.#videoTrack = null;
    this.#trackEnded = null;
    const stream = this.#stream;
    this.#stream = null;
    stopTracks(stream);
  }

  #clearCaptureTimer(): void {
    if (this.#captureTimer !== undefined) this.#platform.clearTimeout(this.#captureTimer);
    this.#captureTimer = undefined;
  }

  #releaseCapture(): void {
    this.#preparedAt = null;
    this.#clearCaptureTimer();
    if (this.#finalizeTimer !== undefined) this.#platform.clearTimeout(this.#finalizeTimer);
    this.#finalizeTimer = undefined;
    const recorder = this.#recorder;
    this.#recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try { if (recorder.state !== "inactive") recorder.stop(); } catch { /* Tracks are always stopped below. */ }
    }
    this.#detachAndStopStream();
    this.#chunks = [];
    this.#bytes = 0;
  }

  #clearResult(): void {
    if (this.#expiryTimer !== undefined) this.#platform.clearTimeout(this.#expiryTimer);
    this.#expiryTimer = undefined;
    const result = this.#result;
    this.#result = null;
    if (result) {
      try { this.#platform.revokeObjectURL(result.url); } catch { /* Browser URL may already be gone. */ }
    }
  }

  #discard(reason: RecordingStopReason | null): void {
    this.#generation++;
    this.#releaseCapture();
    this.#clearResult();
    const resolve = this.#takeStopResolver();
    this.#publish({ ...empty(), reason });
    resolve?.(null);
  }

  #fail(error: string, reason: RecordingStopReason = "error"): void {
    this.#generation++;
    this.#releaseCapture();
    this.#clearResult();
    const resolve = this.#takeStopResolver();
    this.#publish({ ...empty(), state: "error", reason, error });
    resolve?.(null);
  }
}
