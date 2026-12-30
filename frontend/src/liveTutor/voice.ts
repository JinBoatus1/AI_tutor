/**
 * Hands-free voice capture. Watches the microphone level; when the student starts talking it
 * records until they pause, then hands the clip to `onClip`. Also supports push-to-talk.
 *
 * The noise floor adapts while nobody is talking, so a fan or street noise does not count as
 * speech. While the tutor itself is speaking we mute detection (`setMuted`) so it does not
 * transcribe its own voice.
 */

export type VoiceState = "idle" | "listening" | "recording" | "muted";

type Options = {
  onClip: (clip: Blob) => void;
  onSpeechStart?: () => void;
  onState?: (s: VoiceState) => void;
  onLevel?: (level: number) => void;
};

const TICK_MS = 50;
const ONSET_MS = 120; // loud for this long -> start recording
const SILENCE_MS = 1300; // quiet for this long -> end of utterance
const MIN_CLIP_MS = 600; // shorter clips are coughs/clicks
const MAX_CLIP_MS = 25_000;
const MIN_THRESHOLD = 0.012;

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return undefined;
}

export class VoiceListener {
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private buf: Float32Array<ArrayBuffer>;
  private audioStream: MediaStream;
  private timer: number | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private recStart = 0;
  private loudMs = 0;
  private quietMs = 0;
  private noise = 0.005;
  private handsFree = false;
  private muted = false;
  private pushing = false;
  private state: VoiceState = "idle";
  private opts: Options;

  constructor(stream: MediaStream, opts: Options) {
    this.opts = opts;
    this.audioStream = new MediaStream(stream.getAudioTracks());
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.audioStream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    src.connect(this.analyser);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  setHandsFree(on: boolean): void {
    this.handsFree = on;
    if (!on && this.state === "recording" && !this.pushing) this.finish(false);
    this.updateState();
  }

  setMuted(on: boolean): void {
    this.muted = on;
    if (on && this.state === "recording" && !this.pushing) this.finish(false);
    this.loudMs = 0;
    this.updateState();
  }

  /** Push-to-talk: record regardless of level until `pushEnd`. */
  pushStart(): void {
    void this.ctx.resume();
    this.pushing = true;
    if (this.state !== "recording") this.begin();
  }

  pushEnd(): void {
    if (!this.pushing) return;
    this.pushing = false;
    this.finish(true);
  }

  destroy(): void {
    if (this.timer != null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    void this.ctx.close();
  }

  private level(): number {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    return Math.sqrt(sum / this.buf.length);
  }

  private tick(): void {
    if (this.ctx.state === "suspended") void this.ctx.resume();
    const lvl = this.level();
    this.opts.onLevel?.(lvl);
    const threshold = Math.max(MIN_THRESHOLD, this.noise * 3);
    const loud = lvl > threshold;

    if (this.state === "recording") {
      if (this.pushing) return;
      this.quietMs = loud ? 0 : this.quietMs + TICK_MS;
      const len = performance.now() - this.recStart;
      if (this.quietMs >= SILENCE_MS || len >= MAX_CLIP_MS) this.finish(true);
      return;
    }

    // Not recording: learn the background level slowly.
    if (!loud) this.noise = this.noise * 0.97 + lvl * 0.03;
    if (!this.handsFree || this.muted) {
      this.loudMs = 0;
      return;
    }
    this.loudMs = loud ? this.loudMs + TICK_MS : 0;
    if (this.loudMs >= ONSET_MS) this.begin();
  }

  private begin(): void {
    this.chunks = [];
    this.quietMs = 0;
    this.loudMs = 0;
    this.recStart = performance.now() - (this.pushing ? 0 : ONSET_MS);
    const mimeType = pickMimeType();
    const rec = new MediaRecorder(this.audioStream, mimeType ? { mimeType } : undefined);
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    this.recorder = rec;
    rec.start(250);
    this.state = "recording";
    this.opts.onState?.("recording");
    this.opts.onSpeechStart?.();
  }

  private finish(keep: boolean): void {
    const rec = this.recorder;
    this.recorder = null;
    const len = performance.now() - this.recStart;
    if (rec && rec.state !== "inactive") {
      rec.onstop = () => {
        if (!keep || len < MIN_CLIP_MS || this.chunks.length === 0) return;
        this.opts.onClip(new Blob(this.chunks, { type: rec.mimeType || "audio/webm" }));
      };
      rec.stop();
    }
    this.state = "idle";
    this.updateState();
  }

  private updateState(): void {
    if (this.state === "recording") return;
    const s: VoiceState = this.muted ? "muted" : this.handsFree ? "listening" : "idle";
    this.opts.onState?.(s);
  }
}

/** File extension the backend/STT can recognise for a recorded clip. */
export function clipFilename(clip: Blob): string {
  if (clip.type.includes("mp4")) return "speech.mp4";
  if (clip.type.includes("ogg")) return "speech.ogg";
  return "speech.webm";
}
