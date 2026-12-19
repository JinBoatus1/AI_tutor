// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../i18n/LocaleContext", () => ({ useLocale: () => ({ locale: "en", t: (k: string) => k }) }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({}) }));

import type { Homework, HomeworkApi, Message, Problem } from "./api";
import { openAsks } from "./asks";
import { createApproachSaver } from "./approachSaver";
import { splitBlocks } from "./blocks";
import { nextUnsolved } from "./nextUnsolved";
import { rangeToMarkdown } from "./quote";
import MarkdownMessage from "../MarkdownMessage";
import Workspace from "./Workspace";

const problem = (id: string, label: string, statement: string): Problem => ({
  id, label, statement, pages: [1], has_figure: false, status: "todo", approach: "",
  threads: [{ id: "main", quote: "", messages: [] }],
});

const homework = (): Homework => ({
  id: "h1", title: "PS 3", filename: "ps3.pdf", page_count: 1, active_problem: "p1",
  problems: [problem("p1", "1", "Alpha statement"), problem("p2", "2", "Beta statement")],
});

const turn = (question: string, reply: string): Message[] => [
  { role: "student", text: question, at: "" },
  { role: "tutor", text: reply, at: "" },
];

function setup(initial = homework(), overrides = {}) {
  const api = {
    update: vi.fn().mockResolvedValue({}),
    updateProblem: vi.fn().mockResolvedValue({}),
    ask: vi.fn(async (_h: string, _p: string, body: { message: string }) => ({
      messages: turn(body.message, `Reply to ${body.message}`), status: "in_progress" as const,
    })),
    removeThread: vi.fn().mockResolvedValue({}),
    saveApproach: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(
    <MemoryRouter>
      <Workspace initial={initial} initialAsks={openAsks(initial.id)} api={api as unknown as HomeworkApi} />
    </MemoryRouter>,
  );
  return api;
}

const main = () => within(screen.getByRole("region", { name: "Main conversation" }));
const side = () => within(screen.getByRole("region", { name: "Side question" }));
const send = (pane: ReturnType<typeof within>, text: string) => {
  const box = pane.getByRole("textbox");
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Workspace", () => {
  it("keeps the problem and main conversation in view while a side question is asked", async () => {
    const api = setup();
    send(main(), "How do I start?");
    await main().findByText("Reply to How do I start?");
    fireEvent.click(main().getByRole("button", { name: "Ask about this" }));
    send(side(), "Why?");
    await side().findByText("Reply to Why?");

    expect(screen.getByText("Alpha statement")).toBeInTheDocument();
    expect(main().getByText("Reply to How do I start?")).toBeInTheDocument();
    expect(main().queryByText("Why?")).toBeNull();
    const [, pid, body] = api.ask.mock.calls[1] as unknown as [string, string, { thread_id: string; quote: string }];
    expect(pid).toBe("p1");
    expect(body.thread_id).not.toBe("main");
    expect(body.quote).toBe("Reply to How do I start?");
  });

  it("puts a late reply under the problem it was asked on", async () => {
    const api = setup();
    let reply!: (v: { messages: Message[]; status: "in_progress" }) => void;
    api.ask.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    send(main(), "Slow one");
    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Next problem" }));
    reply({ messages: turn("Slow one", "Late reply"), status: "in_progress" });
    expect(screen.getByText("Beta statement")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Late reply")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Previous problem" }));
    expect(await screen.findByText("Late reply")).toBeInTheDocument();
  });

  it("gives the question back when the tutor fails", async () => {
    const api = setup();
    api.ask.mockRejectedValueOnce(new Error("offline"));
    send(main(), "Lost?");
    expect(await main().findByRole("alert")).toHaveTextContent("offline");
    expect(main().getByRole("textbox")).toHaveValue("Lost?");
  });

  it("does not send while an input method is composing", () => {
    const api = setup();
    const box = main().getByRole("textbox");
    fireEvent.change(box, { target: { value: "ni hao" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(api.ask).not.toHaveBeenCalled();
  });

  it("saves the approach before asking, so the tutor sees it", async () => {
    const api = setup();
    fireEvent.change(screen.getByRole("textbox", { name: "My approach" }), { target: { value: "Use parts" } });
    send(main(), "Check it");
    await main().findByText("Reply to Check it");
    expect(api.saveApproach).toHaveBeenCalledWith("h1", "p1", "Use parts", false);
    expect(api.saveApproach.mock.invocationCallOrder[0]).toBeLessThan(api.ask.mock.invocationCallOrder[0]);
  });

  it("shows one Side question tab, not two, until the question is asked", async () => {
    setup();
    const tabs = () => [...document.querySelectorAll(".hw-tabs button")].map((b) => b.textContent);
    expect(tabs()).toEqual(["Main conversation", "+ Side question"]);
    fireEvent.click(screen.getByRole("button", { name: "+ Side question" }));
    expect(tabs()).toEqual(["Main conversation", "Side question"]);
    send(side(), "Why a ring?");
    await side().findByText("Reply to Why a ring?");
    expect(tabs()).toEqual(["Main conversation", "Why a ring?", "+ Side question"]);
  });

  it("still shows a question, and then its reply, after leaving and coming back", async () => {
    let reply!: (v: { messages: Message[]; status: "in_progress" }) => void;
    const api = setup();
    fireEvent.click(screen.getByRole("button", { name: "+ Side question" }));
    api.ask.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    send(side(), "Still there?");
    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    cleanup();

    setup(); // the server does not know the side thread yet
    expect(side().getByText("Still there?")).toBeInTheDocument();
    expect(side().getByRole("status")).toHaveTextContent("Thinking");
    reply({ messages: turn("Still there?", "Yes"), status: "in_progress" });
    expect(await side().findByText("Yes")).toBeInTheDocument();
    expect(side().getAllByText("Still there?")).toHaveLength(1);
    expect(openAsks("h1")).toEqual([]);
  });

  it("gives the question back when it failed while the student was away", async () => {
    let fail!: (e: Error) => void;
    const api = setup();
    api.ask.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    send(main(), "Lost?");
    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    cleanup();
    fail(new Error("offline"));
    await Promise.resolve();

    setup();
    expect(await main().findByRole("alert")).toHaveTextContent("offline");
    expect(main().getByRole("textbox")).toHaveValue("Lost?");
    expect(openAsks("h1")).toEqual([]);
  });

  it("does not repeat a reply the loaded homework already has", async () => {
    let reply!: (v: { messages: Message[]; status: "in_progress" }) => void;
    const api = setup();
    api.ask.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
    send(main(), "Twice?");
    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    cleanup();

    const loaded = homework();
    loaded.problems[0].threads[0].messages = turn("Twice?", "Once");
    setup(loaded);
    reply({ messages: turn("Twice?", "Once"), status: "in_progress" });
    await waitFor(() => expect(main().queryByRole("status")).toBeNull());
    expect(main().getAllByText("Once")).toHaveLength(1);
  });

  it("retries another problem's failed save", async () => {
    const saveApproach = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    setup(homework(), { saveApproach });
    const box = screen.getByRole("textbox", { name: "My approach" });
    fireEvent.change(box, { target: { value: "Plan A" } });
    fireEvent.blur(box);
    await screen.findByRole("button", { name: "Not saved. Retry" });
    fireEvent.click(screen.getByRole("button", { name: "Next problem" }));
    fireEvent.click(screen.getByRole("button", { name: "Not saved. Retry" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Not saved. Retry" })).toBeNull());
    expect(saveApproach).toHaveBeenLastCalledWith("h1", "p1", "Plan A", false);
  });

  it("sends unsaved notes the moment the page closes", () => {
    const api = setup();
    fireEvent.change(screen.getByRole("textbox", { name: "My approach" }), { target: { value: "Last words" } });
    fireEvent(window, new Event("pagehide"));
    expect(api.saveApproach).toHaveBeenCalledWith("h1", "p1", "Last words", true);
  });

  describe("editing the approach in place", () => {
    const withApproach = () => {
      const hw = homework();
      hw.problems[0].approach = "First step\n\nSecond step\n\nThird step";
      return setup(hw);
    };
    const pane = () => within(screen.getByRole("region", { name: "My approach" }));
    const click = (el: Element) => {
      fireEvent.pointerDown(el);
      const box = pane().queryByRole("textbox");
      if (box && !box.contains(el)) fireEvent.blur(box);
      fireEvent.click(el);
    };
    const box = () => pane().getByRole("textbox") as HTMLTextAreaElement;

    it("turns only the clicked paragraph into a text box", () => {
      const api = withApproach();
      click(pane().getByText("Second step"));
      expect(box().value).toBe("Second step");
      expect(pane().getByText("First step")).toBeTruthy();
      fireEvent.change(box(), { target: { value: "Use parts" } });
      fireEvent.blur(box());
      expect(pane().queryByRole("textbox")).toBeNull();
      expect(api.saveApproach).toHaveBeenLastCalledWith("h1", "p1", "First step\n\nUse parts\n\nThird step", false);
    });

    it("moves straight to another paragraph, also when the first was emptied", () => {
      withApproach();
      click(pane().getByText("First step"));
      fireEvent.change(box(), { target: { value: "" } });
      click(pane().getByText("Third step"));
      expect(box().value).toBe("Third step");
      fireEvent.change(box(), { target: { value: "Last step" } });
      fireEvent.blur(box());
      fireEvent.click(pane().getByRole("button", { name: "Edit all" }));
      expect(box().value).toBe("Second step\n\nLast step");
    });

    it("clears everything in one click, saves that, and gives it back on undo", async () => {
      const api = withApproach();
      click(pane().getByText("First step")); // also with a paragraph open
      fireEvent.click(pane().getByRole("button", { name: "Clear" }));
      expect(box().value).toBe("");
      await waitFor(() => expect(api.saveApproach).toHaveBeenLastCalledWith("h1", "p1", "", false));
      fireEvent.click(pane().getByRole("button", { name: "Undo clear" }));
      expect(pane().getByText("First step")).toBeInTheDocument();
      expect(pane().getByText("Third step")).toBeInTheDocument();
      expect(pane().queryByRole("button", { name: "Undo clear" })).toBeNull();
      await waitFor(() => expect(api.saveApproach.mock.lastCall?.[2]).toContain("Second step"));
    });

    it("continues the last paragraph when clicking below the text", () => {
      withApproach();
      click(pane().getByText("First step").closest(".hw-approach-body")!);
      expect(box().value).toBe("Third step");
    });
  });

  it("splits into paragraphs without cutting formulas, code or list items", () => {
    const parts = ["Intro\nline two", "$$\na\n\n+ b\n$$", "1. one\n\n   more of one", "```\nx\n\ny\n```", "End"];
    const text = parts.join("\n\n");
    expect(splitBlocks(text).map((b) => text.slice(b.start, b.end))).toEqual(parts);
  });

  it("marks problems solved, moves on, and finishes", async () => {
    const api = setup();
    fireEvent.click(screen.getByRole("button", { name: "Solved, next problem" }));
    expect(screen.getByText("Beta statement")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 solved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mark as solved" }));
    expect(screen.getByText(/All problems solved/)).toBeInTheDocument();
    await waitFor(() => expect(api.updateProblem).toHaveBeenCalledWith("h1", "p2", { status: "done" }));
  });

  it("changes problem on a horizontal swipe, not a vertical one", () => {
    setup();
    const swipe = (dx: number, dy: number) => {
      const el = screen.getByText(/(Alpha|Beta) statement/);
      fireEvent.touchStart(el, { touches: [{ clientX: 200, clientY: 200 }] });
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: 200 + dx, clientY: 200 + dy }] });
    };
    swipe(-80, 100);
    expect(screen.getByText("Alpha statement")).toBeInTheDocument();
    swipe(-120, 10);
    expect(screen.getByText("Beta statement")).toBeInTheDocument();
    swipe(120, 10);
    expect(screen.getByText("Alpha statement")).toBeInTheDocument();
  });
});

describe("nextUnsolved", () => {
  it("wraps around and reports when nothing is left", () => {
    const list = (...s: ("todo" | "done")[]) => s.map((status) => ({ status }));
    expect(nextUnsolved(list("todo", "done", "todo"), 2)).toBe(0);
    expect(nextUnsolved(list("todo", "done", "todo"), 0)).toBe(2);
    expect(nextUnsolved(list("done", "todo"), 1)).toBe(-1);
  });
});

describe("MarkdownMessage", () => {
  it("keeps norms and products of magnitudes whole, and still unglues table rows", () => {
    const { container } = render(
      <MarkdownMessage>{"Bound $||x||$ by $|a||b|$.\n\n| L | N ||---|---|| 64 | 256 |"}</MarkdownMessage>,
    );
    const tex = [...container.querySelectorAll("annotation")].map((a) => a.textContent);
    expect(tex).toEqual(["||x||", "|a||b|"]);
    expect(container.querySelectorAll("tr")).toHaveLength(2);
  });
});

describe("createApproachSaver", () => {
  it("never overlaps saves and sends the newest text last", async () => {
    const sent: string[] = [];
    const release: (() => void)[] = [];
    const saver = createApproachSaver((_pid, text) => {
      sent.push(text);
      return new Promise<void>((resolve) => release.push(resolve));
    }, () => {});
    saver.queue("p", "a");
    const first = saver.flush("p");
    saver.queue("p", "ab");
    saver.queue("p", "abc");
    void saver.flush("p");
    expect(sent).toEqual(["a"]);
    release[0]();
    await waitFor(() => expect(sent).toEqual(["a", "abc"]));
    release[1]();
    expect(await first).toBe(true);
  });

  it("keeps the text after a failure", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(undefined);
    const states: string[] = [];
    const saver = createApproachSaver(save, (st) => states.push(st));
    saver.queue("p", "a");
    expect(await saver.flush("p")).toBe(false);
    expect(await saver.flush("p")).toBe(true);
    expect(save.mock.calls).toEqual([["p", "a", false], ["p", "a", false]]);
    expect(states[states.length - 1]).toBe("saved");
  });
});

describe("createApproachSaver across problems", () => {
  it("reports an error, not endless saving, while another problem is unsaved", async () => {
    const save = vi.fn((pid: string) => (pid === "bad" ? Promise.reject(new Error("x")) : Promise.resolve()));
    const states: string[] = [];
    const saver = createApproachSaver(save, (st) => states.push(st));
    saver.queue("bad", "a");
    await saver.flush("bad");
    saver.queue("good", "b");
    await saver.flush("good");
    expect(states[states.length - 1]).toBe("error");
  });
});

describe("rangeToMarkdown", () => {
  it("recovers LaTeX, even when a formula is only partly selected", () => {
    const { container } = render(<MarkdownMessage>{"Let $x^2$ be so.\n\n$$\n\\frac{1}{2}\n$$"}</MarkdownMessage>);
    const range = document.createRange();
    range.setStart(container.querySelector("p")!.firstChild!, 0);
    const inner = container.querySelector(".katex-display .katex-html")!;
    range.setEnd(inner, 0);
    expect(rangeToMarkdown(range)).toBe("Let $x^2$ be so.\n\n$$\n\\frac{1}{2}\n$$");
  });
});
