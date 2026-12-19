import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../i18n/LocaleContext";
import type { ToolCall } from "../voice/realtimeCall";
import { useVoiceCall } from "../voice/useVoiceCall";
import { useVoiceSettings } from "../voice/voiceSettings";
import type { HomeworkApi, Message, Problem } from "./api";

const APPROACH_SETTLE_MS = 2000;
const MAX_CONTEXT = 4000;
const MAX_ANSWER = 4000;

type Line = { id: string; pid: string; role: Message["role"]; text: string; final: boolean };

type Options = {
  hid: string;
  problem: Problem;
  api: HomeworkApi;
  /** Saves what the voice tutor is about to read from the server. */
  beforeCall: (pid: string) => Promise<unknown>;
  /** Adds what was said to the problem's main conversation on screen. */
  onSpoken: (pid: string, messages: Message[]) => void;
  onError: (e: unknown) => void;
  /** Asks the written tutor in the main conversation; null if it is busy or failed. */
  askWritten: (pid: string, question: string) => Promise<string | null>;
};

/**
 * A voice call about the open problem. It stays up when the student moves to another problem, and
 * everything said is kept in the main conversation of the problem it was said about.
 */
export function useProblemVoice({ hid, problem, api, beforeCall, onSpoken, onError, askWritten }: Options) {
  const { locale } = useLocale();
  const settings = useVoiceSettings();
  const [lines, setLines] = useState<Line[]>([]);
  const linesRef = useRef(lines);
  const pidRef = useRef(problem.id);
  pidRef.current = problem.id;

  const update = (next: Line[]) => {
    linesRef.current = next;
    setLines(next);
  };

  /** Move finished lines from the live captions into the saved conversation. */
  const keep = async (all: boolean, exiting = false): Promise<void> => {
    const done = linesRef.current.filter((l) => all || l.final);
    if (!done.length) return;
    update(linesRef.current.filter((l) => !done.includes(l)));
    const byProblem = new Map<string, Message[]>();
    const at = new Date().toISOString();
    for (const { pid, role, text } of done) {
      if (text.trim() && text !== "…") byProblem.set(pid, [...(byProblem.get(pid) ?? []), { role, text, at }]);
    }
    await Promise.all(
      [...byProblem].map(async ([pid, messages]) => {
        onSpoken(pid, messages);
        await api.saveSpoken(hid, pid, messages.map(({ role, text }) => ({ role, text })), exiting).catch(onError);
      }),
    );
  };
  const keepRef = useRef(keep);
  keepRef.current = keep;

  const onToolCall = async (tool: ToolCall) => {
    const reply = (output: object) => call.sendToolResult(tool.callId, JSON.stringify(output));
    if (tool.name !== "write_in_chat") return reply({ error: `Unknown tool ${tool.name}.` });
    let question = "";
    try {
      question = String((JSON.parse(tool.args) as { question?: unknown }).question ?? "").trim();
    } catch {
      /* malformed arguments: treated as empty */
    }
    if (!question) return reply({ status: "not_written", reason: "No question was given." });
    await keep(false); // the written tutor reads the conversation from the server
    const answer = await askWritten(pidRef.current, question);
    reply(
      answer
        ? { status: "shown_in_chat", answer: answer.slice(0, MAX_ANSWER) }
        : { status: "not_written", reason: "The written tutor is busy or could not answer. Ask the student to try again." },
    );
  };

  const call = useVoiceCall(
    {
      onTranscript: ({ id, role, text, final }) => {
        const known = linesRef.current.find((l) => l.id === id);
        const line: Line = { id, pid: known?.pid ?? pidRef.current, role, text, final };
        update(known ? linesRef.current.map((l) => (l === known ? line : l)) : [...linesRef.current, line]);
      },
      onDropLine: (id) => update(linesRef.current.filter((l) => l.id !== id)),
      onToolCall: (tool) => void onToolCall(tool),
    },
    async (body) => {
      await beforeCall(pidRef.current);
      return api.voiceCall(hid, pidRef.current, body);
    },
  );
  const { active, start, interrupt, sendContext } = call;

  useEffect(() => {
    if (!active) void keepRef.current(true);
  }, [active]);
  useEffect(() => {
    const onHide = () => void keepRef.current(true, true);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      void keepRef.current(true);
    };
  }, []);

  // Tell the tutor when the student moves to another problem or changes their notes.
  const { id, label, statement, approach } = problem;
  const told = useRef({ id, approach });
  useEffect(() => {
    if (!active) {
      told.current = { id, approach };
      return;
    }
    const notes = approach.trim().slice(0, MAX_CONTEXT) || "(nothing written yet)";
    if (told.current.id !== id) {
      told.current = { id, approach };
      interrupt();
      void keepRef.current(false);
      sendContext(
        `The student moved to problem ${label}; from now on talk about this one.\n${statement.slice(0, MAX_CONTEXT)}\nTheir approach notes: ${notes}`,
      );
      return;
    }
    if (told.current.approach === approach) return;
    const timer = window.setTimeout(() => {
      told.current = { id, approach };
      sendContext(`The student's approach notes are now: ${notes}`);
    }, APPROACH_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [active, id, label, statement, approach, interrupt, sendContext]);

  const startCall = useCallback(
    () => start({ textbookId: "", sectionHint: null, lessonSection: null, locale, voice: settings.voice }),
    [locale, settings.voice, start],
  );

  return {
    call,
    start: startCall,
    /** Hidden when voice is switched off, unless a call is still up. */
    shown: settings.enabled || active,
    live: lines.filter((l) => l.pid === id),
  };
}

export type ProblemVoice = ReturnType<typeof useProblemVoice>;
