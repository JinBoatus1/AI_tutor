// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VoicePicker from "../profile/VoicePicker";
import { playClip } from "./clip";
import { CallEventReducer } from "./realtimeCall";
import { useTourNarration } from "./useTourNarration";
import VoiceToggle from "./VoiceToggle";
import { readVoiceSettings, writeVoiceSettings } from "./voiceSettings";

vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));

/** Each clip's "audio" is its text, so `playing` lists what is sounding. */
let playing: FakeAudio[] = [];
class FakeAudio {
  onended: () => void = () => {};
  onerror: () => void = () => {};
  text: string;
  constructor(src: string) {
    this.text = src.split("base64,")[1];
  }
  play() {
    playing.push(this);
    return Promise.resolve();
  }
  pause() {
    playing = playing.filter((a) => a !== this);
  }
  end() {
    this.pause();
    this.onended();
  }
}
const sounding = () => playing.map((a) => a.text);
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const reply = (audio: string) => ({ ok: true, json: async () => ({ text: audio, audio }) }) as Response;

beforeEach(() => {
  vi.useFakeTimers();
  playing = [];
  localStorage.clear();
  vi.stubGlobal("Audio", FakeAudio);
});
afterEach(() => {
  cleanup();
  writeVoiceSettings({ enabled: false }); // silences whatever a test left playing
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("only one voice, and any action stops it", () => {
  it("stops a clip on a click or key, but not on Tab", async () => {
    const clip = playClip({ text: "a", audio: "a" });
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(sounding()).toEqual(["a"]);
    fireEvent.pointerDown(document.body);
    expect(sounding()).toEqual([]);
    expect(await clip.done).toBe("stopped");
  });

  it("plays only the last voice clicked, even if an earlier sample arrives later", async () => {
    const waiting = new Map<string, (r: Response) => void>();
    vi.stubGlobal("fetch", (url: string) =>
      new Promise((r) => waiting.set(new URL(url, "http://x").searchParams.get("voice")!, r)));
    render(<VoicePicker />);
    fireEvent.click(screen.getByRole("radio", { name: /Coral/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Ash/ }));
    waiting.get("ash")!(reply("ash"));
    await settle();
    expect(sounding()).toEqual(["ash"]);
    waiting.get("coral")!(reply("coral"));
    await settle();
    expect(sounding()).toEqual(["ash"]);
    fireEvent.click(screen.getByRole("radio", { name: /Sage/ }));
    expect(sounding()).toEqual([]); // at once, before the new sample is there
  });

  it("the speaker button silences everything and remembers it", () => {
    playClip({ text: "a", audio: "a" });
    render(<VoiceToggle />);
    fireEvent.click(screen.getByRole("button", { name: "voice.turnOff" }));
    expect(sounding()).toEqual([]);
    expect(readVoiceSettings().enabled).toBe(false);
    expect(screen.getByRole("button", { name: "voice.turnOn" })).toBeInTheDocument();
  });

  it("a late cancel is not an error", () => {
    const states: string[] = [];
    const r = new CallEventReducer({ onState: (s) => states.push(s), onTranscript: () => {} });
    r.handle({ type: "error", error: { code: "response_cancel_not_active", message: "x" } });
    expect(states).toEqual([]);
  });
});

describe("tour narration", () => {
  const tour = (next: () => void, index = 0) => {
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => reply(JSON.parse(String(init.body)).text));
    return renderHook(({ i }) => useTourNarration(["one", "two"], i, next), { initialProps: { i: index } });
  };

  it("reads a step, moves on when it ends, and stays on the last one", async () => {
    const next = vi.fn();
    const hook = tour(next);
    await settle();
    expect(sounding()).toEqual(["one"]);
    playing[0].end();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(next).toHaveBeenCalledTimes(1);
    hook.rerender({ i: 1 });
    await settle();
    expect(sounding()).toEqual(["two"]);
    playing[0].end();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("does not move on by itself once the student has interrupted", async () => {
    const next = vi.fn();
    tour(next);
    await settle();
    fireEvent.pointerDown(document.body);
    expect(sounding()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(next).not.toHaveBeenCalled();
  });
});
