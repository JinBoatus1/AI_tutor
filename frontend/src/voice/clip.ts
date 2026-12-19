import { apiUrl } from "../apiBase";
import { onUserAction, takeStage } from "./stage";

export interface Clip {
  text: string;
  /** Base64 MP3. */
  audio: string;
}

/** "blocked": the browser refuses sound until the visitor touches the page. "stopped": the student did something else. */
export type ClipEnd = "ended" | "stopped" | "blocked";

async function readClip(resp: Response): Promise<Clip> {
  const data = (await resp.json()) as Partial<Clip>;
  if (!resp.ok || !data.text || !data.audio) throw new Error(`HTTP ${resp.status}`);
  return { text: data.text, audio: data.audio };
}

export const fetchGreeting = (
  body: { name: string; course: string; locale: string; voice: string },
  signal: AbortSignal,
) =>
  fetch(apiUrl("/api/voice/greeting"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }).then(readClip);

export const fetchSample = (voice: string, locale: string) =>
  fetch(apiUrl(`/api/voice/sample?${new URLSearchParams({ voice, locale })}`)).then(readClip);

const narrations = new Map<string, Promise<Clip>>();

/** One step of the tour, read aloud. Kept, so a step can be fetched ahead and replayed. */
export function fetchNarration(text: string, voice: string): Promise<Clip> {
  const key = `${voice}:${text}`;
  let clip = narrations.get(key);
  if (!clip) {
    clip = fetch(apiUrl("/api/voice/narrate"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice }),
    }).then(readClip);
    clip.catch(() => narrations.delete(key));
    narrations.set(key, clip);
  }
  return clip;
}

/** Plays a clip until it ends, something else speaks, or the student clicks or types anything. */
export function playClip(clip: Clip): { done: Promise<ClipEnd>; stop: () => void } {
  const audio = new Audio(`data:audio/mpeg;base64,${clip.audio}`);
  let settle: (how: ClipEnd) => void = () => {};
  const done = new Promise<ClipEnd>((resolve) => {
    settle = resolve;
  });
  const stop = () => {
    audio.pause();
    finish("stopped");
  };
  const leave = takeStage(stop);
  const unlisten = onUserAction(stop);
  const finish = (how: ClipEnd) => {
    unlisten();
    leave();
    settle(how);
  };
  audio.onended = () => finish("ended");
  audio.onerror = () => finish("stopped");
  audio.play().catch((e: unknown) => {
    finish((e as { name?: string } | null)?.name === "NotAllowedError" ? "blocked" : "stopped");
  });
  return { done, stop };
}
