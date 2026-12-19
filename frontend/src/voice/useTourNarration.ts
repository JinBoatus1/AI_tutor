import { useEffect, useRef } from "react";
import { fetchNarration, playClip } from "./clip";
import { useVoiceSettings } from "./voiceSettings";

const PAUSE_MS = 900;

/**
 * Reads each tour step aloud and moves on by itself when it has finished. Any click or key stops the
 * voice at once, and then the student goes at their own pace. `texts` is null while no tour runs.
 */
export function useTourNarration(texts: string[] | null, index: number, next: () => void): void {
  const { enabled, voice } = useVoiceSettings();
  const nextRef = useRef(next);
  nextRef.current = next;
  const text = enabled ? texts?.[index] : undefined;
  const following = enabled ? texts?.[index + 1] : undefined;

  useEffect(() => {
    if (!text) return;
    let gone = false;
    let stop = () => {};
    let timer = 0;
    const read = async () => {
      const clip = await fetchNarration(text, voice);
      if (gone) return;
      const playing = playClip(clip);
      stop = playing.stop;
      if (following) fetchNarration(following, voice).catch(() => {}); // ready when its turn comes
      if ((await playing.done) === "ended" && !gone && following) {
        timer = window.setTimeout(() => nextRef.current(), PAUSE_MS);
      }
    };
    read().catch(() => {}); // no voice for this step: the text is on screen
    return () => {
      gone = true;
      stop();
      window.clearTimeout(timer);
    };
  }, [text, following, voice]);
}
