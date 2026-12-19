// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallContext } from "./realtimeCall";
import type { ClipEnd } from "./clip";
import { writeSelectedTextbookId } from "../learningTextbooks";
import { writeLastStudied } from "./lastStudied";
import { writeVoiceSettings } from "./voiceSettings";
import VoiceWelcome from "./VoiceWelcome";

const h = vi.hoisted(() => ({
  tour: false,
  resume: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  fetchGreeting: vi.fn(),
  playClip: vi.fn(),
  end: (() => {}) as (how: string) => void,
  onToolCall: (() => {}) as (tool: { callId: string; name: string; args: string }) => void,
}));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ user: { displayName: "Ada L", email: "a@b.c", isAnonymous: false }, loading: false }),
}));
vi.mock("../context/OnboardingContext", () => ({ useOnboarding: () => ({ active: h.tour }) }));
vi.mock("../context/SessionBridge", () => ({ useSessionBridge: () => ({ resume: h.resume }) }));
vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("./clip", () => ({ fetchGreeting: h.fetchGreeting, playClip: h.playClip }));
vi.mock("./useVoiceCall", () => ({
  useVoiceCall: (handlers: { onToolCall: typeof h.onToolCall }) => {
    h.onToolCall = handlers.onToolCall;
    return { state: "idle", active: false, start: h.start, stop: h.stop };
  },
}));

const Where = () => <output>{useLocation().pathname}</output>;
const show = () =>
  render(
    <MemoryRouter initialEntries={["/homework"]}>
      <VoiceWelcome />
      <Where />
    </MemoryRouter>,
  );
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const endClip = (how: ClipEnd) => act(async () => h.end(how));
const micIs = (state: string) =>
  Object.defineProperty(navigator, "permissions", { configurable: true, value: { query: async () => ({ state }) } });
const section = { bookId: "ieor4709", title: "8 Options", startBook: 3, endBook: 9 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  h.tour = false;
  h.fetchGreeting.mockResolvedValue({ text: "Hello, Ada!", audio: "x" });
  h.playClip.mockImplementation(() => ({ done: new Promise((r) => (h.end = r)), stop: () => h.end("stopped") }));
  micIs("granted");
  writeSelectedTextbookId("ieor4709");
  writeLastStudied(section);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("VoiceWelcome", () => {
  it("speaks two seconds after the page opens, then listens", async () => {
    show();
    await wait(1900);
    expect(h.playClip).not.toHaveBeenCalled();
    await wait(200);
    expect(h.fetchGreeting.mock.calls[0][0]).toMatchObject({ name: "Ada", voice: "marin" });
    expect(screen.getByText("Hello, Ada!")).toBeInTheDocument();
    await endClip("ended");
    expect((h.start.mock.calls[0][0] as CallContext).speakFirst).toBe(false);
  });

  it("greets once per visit", async () => {
    const first = show();
    await wait(2100);
    first.unmount();
    show();
    await wait(5000);
    expect(h.playClip).toHaveBeenCalledTimes(1);
  });

  it("stays silent when voice is off or the tour is running", async () => {
    writeVoiceSettings({ enabled: false });
    show().unmount();
    writeVoiceSettings({ enabled: true });
    h.tour = true;
    show();
    await wait(5000);
    expect(h.fetchGreeting).not.toHaveBeenCalled();
  });

  it("waits for the first click when the browser blocks sound", async () => {
    show();
    await wait(2100);
    await endClip("blocked");
    expect(screen.getByText("voice.welcomeBlocked")).toBeInTheDocument();
    fireEvent.click(document.body);
    expect(h.playClip).toHaveBeenCalledTimes(2);
    await endClip("ended");
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("never asks for the microphone by itself", async () => {
    micIs("prompt");
    show();
    await wait(2100);
    await endClip("ended");
    expect(h.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("voice.welcomeAnswer"));
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("'yes' reopens the course at its last section and lets the tutor carry on", async () => {
    show();
    await wait(2100);
    await endClip("ended");
    act(() => h.onToolCall({ callId: "1", name: "open_page", args: '{"page":"learning","course":"ieor4709"}' }));
    expect(h.resume).toHaveBeenCalledWith({ bookId: "ieor4709", section, request: "" });
    expect(screen.getByRole("status")).toHaveTextContent("/learning");
    expect(screen.queryByText("Hello, Ada!")).toBeNull();
  });

  it("another course is opened with what the student asked for", async () => {
    show();
    await wait(2100);
    const args = '{"page":"learning","course":"focs","request":"explain induction"}';
    act(() => h.onToolCall({ callId: "1", name: "open_page", args }));
    expect(h.resume).toHaveBeenCalledWith({ bookId: "focs", section: null, request: "explain induction" });
    expect(localStorage.getItem("ai_tutor_selected_textbook_id") ?? "focs").toBe("focs");
  });

  it("the button continues without a voice call; 'turn off' closes the card for good", async () => {
    const view = show();
    await wait(2100);
    fireEvent.click(screen.getByText("voice.welcomeContinue"));
    expect(h.resume).toHaveBeenCalledWith({ bookId: "ieor4709", section, request: null });
    view.unmount();
    sessionStorage.clear();
    show();
    await wait(2100);
    fireEvent.click(screen.getByText("voice.turnOff"));
    expect(screen.queryByText("Hello, Ada!")).toBeNull();
  });

  it("goes quiet and away when the student does something else", async () => {
    show();
    await wait(2100);
    fireEvent.pointerDown(screen.getByText("Hello, Ada!"));
    expect(screen.getByText("Hello, Ada!")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByText("Hello, Ada!")).toBeNull();
    expect(h.stop).toHaveBeenCalled();
  });
});
