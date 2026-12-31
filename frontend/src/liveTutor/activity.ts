/**
 * Pure helpers for Live Tutor: motion detection on tiny grayscale frames, the idle-check
 * schedule, and turning a tutor reply into something a speech synthesizer can read.
 * Kept free of DOM/React so they are easy to test.
 */

/** Grayscale sample size used for motion detection (cheap: 4,800 pixels). */
export const SAMPLE_W = 80;
export const SAMPLE_H = 60;

/** RGBA pixels -> one luminance byte per pixel. */
export function toGray(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    out[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return out;
}

/**
 * Fraction of pixels whose brightness changed by more than `pixelThreshold`.
 * A hand moving or a new line of ink shows up as a few percent; sensor noise and slow
 * lighting drift stay near zero.
 */
export function changedFraction(prev: Uint8Array, cur: Uint8Array, pixelThreshold = 18): number {
  if (prev.length !== cur.length || cur.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i < cur.length; i++) {
    if (Math.abs(cur[i] - prev[i]) > pixelThreshold) changed++;
  }
  return changed / cur.length;
}

/** Above this fraction of changed pixels we count the student as active. */
export const MOTION_FRACTION = 0.008;

/**
 * Decides when to proactively check in. The first check-in comes after `thresholdMs` of
 * stillness; if the student stays still after that, the next one waits twice as long, and so
 * on, so we never nag. Any activity (motion, speech, a tutor turn) resets it.
 */
export class IdleSchedule {
  private lastActivity: number;
  private prompts = 0;
  private promptedAt = 0;
  thresholdMs: number;

  constructor(thresholdMs: number, now: number) {
    this.thresholdMs = thresholdMs;
    this.lastActivity = now;
  }

  activity(now: number): void {
    this.lastActivity = now;
    this.prompts = 0;
    this.promptedAt = 0;
  }

  /** Milliseconds the student has been still. */
  idleFor(now: number): number {
    return now - this.lastActivity;
  }

  /** When the next check-in is due (epoch ms). */
  nextDueAt(): number {
    if (this.prompts === 0) return this.lastActivity + this.thresholdMs;
    return this.promptedAt + this.thresholdMs * 2 ** this.prompts;
  }

  due(now: number): boolean {
    return now >= this.nextDueAt();
  }

  /** Record that we checked in, without counting it as student activity. */
  prompted(now: number): void {
    this.prompts += 1;
    this.promptedAt = now;
  }
}

/** Strip Markdown/LaTeX so text-to-speech doesn't read out dollar signs and backslashes. */
export function speakable(text: string): string {
  return text
    .replace(/\$\$?([^$]+)\$\$?/g, (_, m: string) => latexToWords(m))
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function latexToWords(tex: string): string {
  return tex
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, "$1 over $2")
    .replace(/\\sqrt\{([^}]*)\}/g, "square root of $1")
    .replace(/\^\{?2\}?/g, " squared")
    .replace(/\^\{?3\}?/g, " cubed")
    .replace(/\^\{([^}]*)\}/g, " to the $1")
    .replace(/\^(\w)/g, " to the $1")
    .replace(/\\cdot|\\times/g, " times ")
    .replace(/\\le(q)?/g, " less than or equal to ")
    .replace(/\\ge(q)?/g, " greater than or equal to ")
    .replace(/\\neq/g, " not equal to ")
    .replace(/\\pm/g, " plus or minus ")
    .replace(/\\[a-zA-Z]+/g, (m) => ` ${m.slice(1)} `)
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** BCP-47 tag for speech synthesis from the app locale. */
export function speechLang(locale: string): string {
  if (locale === "zh") return "zh-CN";
  if (locale === "es") return "es-ES";
  return "en-US";
}
