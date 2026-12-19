import { useEffect, useState } from "react";
import { silence } from "./stage";

/** Voices the live tutor and the spoken greeting both have. Keep in sync with VOICES in backend/voice_call.py. */
export const VOICES = ["marin", "cedar", "coral", "sage", "ash", "verse"] as const;
export type VoiceId = (typeof VOICES)[number];

/** Stored in this browser only, like the theme. */
export interface VoiceSettings {
  enabled: boolean;
  voice: VoiceId;
  /** What the tutor calls the student; empty means the account's name. */
  name: string;
}

const STORAGE_KEY = "ai_tutor_voice_settings";
const CHANGED = "ai-tutor-voice-settings-changed";
const DEFAULTS: VoiceSettings = { enabled: true, voice: "marin", name: "" };

export function readVoiceSettings(): VoiceSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<VoiceSettings> | null;
    if (!raw || typeof raw !== "object") return DEFAULTS;
    return {
      enabled: raw.enabled !== false,
      voice: VOICES.find((v) => v === raw.voice) ?? DEFAULTS.voice,
      name: typeof raw.name === "string" ? raw.name.slice(0, 40) : "",
    };
  } catch {
    return DEFAULTS;
  }
}

export function writeVoiceSettings(change: Partial<VoiceSettings>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readVoiceSettings(), ...change }));
  } catch {
    /* storage unavailable: the defaults stay */
  }
  if (change.enabled === false) silence();
  window.dispatchEvent(new Event(CHANGED));
}

export function useVoiceSettings(): VoiceSettings {
  const [settings, setSettings] = useState(readVoiceSettings);
  useEffect(() => {
    const sync = () => setSettings(readVoiceSettings());
    window.addEventListener(CHANGED, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return settings;
}

/** The name set in the profile, else the account's first name ("Bo Jin" -> "Bo"), else none: never the email. */
export function spokenName(
  settings: VoiceSettings,
  user: { displayName: string | null; isAnonymous: boolean } | null,
): string {
  if (settings.name.trim()) return settings.name.trim();
  if (!user || user.isAnonymous) return "";
  const first = user.displayName?.trim().split(/\s+/)[0] ?? "";
  return first.includes("@") ? "" : first;
}
