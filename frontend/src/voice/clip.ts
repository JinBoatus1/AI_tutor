import { apiUrl } from "../apiBase";
import { takeStage } from "./stage";

export interface Clip {
  text: string;
  /** Base64 MP3. */
  audio: string;
}

/** "blocked": the browser refuses sound until the visitor touches the page. "stopped": something else took over. */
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
  const finish = (how: ClipEnd) => {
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
