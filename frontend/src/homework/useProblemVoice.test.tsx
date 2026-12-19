// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallHandlers } from "../voice/realtimeCall";
import type { HomeworkApi, Problem } from "./api";
import { useProblemVoice } from "./useProblemVoice";

const h = vi.hoisted(() => ({
  active: true,
  handlers: {} as CallHandlers,
  call: {} as Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("../voice/useVoiceCall", () => ({
  useVoiceCall: (handlers: CallHandlers) => {
    h.handlers = handlers;
    return { ...h.call, active: h.active };
  },
}));

const problem = (id: string): Problem => ({
  id, label: id, statement: `Statement ${id}`, pages: [], has_figure: false, status: "todo", approach: "", threads: [],
});
const say = (id: string, role: "student" | "tutor", text: string, final = true) =>
  act(() => h.handlers.onTranscript({ id, role, text, final }));

function setup() {
  const saveSpoken = vi.fn().mockResolvedValue(undefined);
  const onSpoken = vi.fn();
  const askWritten = vi.fn().mockResolvedValue("Full answer");
  const hook = renderHook(({ p }) =>
    useProblemVoice({
      hid: "h1", problem: p, api: { saveSpoken } as unknown as HomeworkApi, beforeCall: async () => {},
      onSpoken, onError: () => {}, askWritten,
    }), { initialProps: { p: problem("p1") } });
  return { hook, saveSpoken, onSpoken, askWritten };
}

beforeEach(() => {
  h.active = true;
  for (const k of ["start", "interrupt", "sendContext", "sendToolResult"]) h.call[k] = vi.fn();
});
afterEach(cleanup);

describe("useProblemVoice", () => {
  it("shows words as they come and keeps them when the call ends", () => {
    const { hook, saveSpoken } = setup();
    say("a", "student", "why", false);
    expect(hook.result.current.live.map((l) => l.text)).toEqual(["why"]);
    say("a", "student", "why is it causal");
    say("b", "tutor", "Look at the ROC.");
    h.active = false;
    hook.rerender({ p: problem("p1") });
    expect(hook.result.current.live).toEqual([]);
    expect(saveSpoken).toHaveBeenCalledTimes(1);
    expect(saveSpoken.mock.calls[0].slice(0, 3)).toEqual(["h1", "p1", [
      { role: "student", text: "why is it causal" }, { role: "tutor", text: "Look at the ROC." },
    ]]);
  });

  it("goes along to another problem, leaving what was said with the first one", () => {
    const { hook, saveSpoken } = setup();
    say("a", "tutor", "About one.");
    hook.rerender({ p: problem("p2") });
    expect(h.call.interrupt).toHaveBeenCalledTimes(1);
    expect(h.call.sendContext.mock.calls[0][0]).toContain("Statement p2");
    expect(saveSpoken.mock.calls[0][1]).toBe("p1");
    say("b", "student", "About two.");
    expect(hook.result.current.live.map((l) => l.pid)).toEqual(["p2"]);
  });

  it("has the written tutor answer in the chat, with the conversation saved first", async () => {
    const { saveSpoken, askWritten } = setup();
    say("a", "student", "give me the full solution");
    await act(async () => h.handlers.onToolCall?.({ callId: "c", name: "write_in_chat", args: '{"question":"Solve p1"}' }));
    expect(askWritten).toHaveBeenCalledWith("p1", "Solve p1");
    expect(saveSpoken.mock.invocationCallOrder[0]).toBeLessThan(askWritten.mock.invocationCallOrder[0]);
    expect(h.call.sendToolResult).toHaveBeenCalledWith("c", JSON.stringify({ status: "shown_in_chat", answer: "Full answer" }));
  });
});
