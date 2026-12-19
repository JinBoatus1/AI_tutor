import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useVerticalSplitPct } from "../hooks/useVerticalSplitPct";
import { useLocale } from "../i18n/LocaleContext";
import {
  MAIN_THREAD, notifyHomeworkChanged, type Homework, type HomeworkApi, type Message, type Problem, type ProblemStatus,
} from "./api";
import { forgetAsk, startAsk, type Ask } from "./asks";
import { createApproachSaver, type SaveState } from "./approachSaver";
import { nextUnsolved } from "./nextUnsolved";
import { ApproachPane, ProblemEditor, StatementPane } from "./ProblemPane";
import { rangeToMarkdown } from "./quote";
import { homeworkStrings } from "./strings";
import ThreadPane from "./ThreadPane";
import { useProblemVoice } from "./useProblemVoice";

const SPLIT_MIN = 18;
const SPLIT_MAX = 75;
const SWIPE_PX = 60;
const MAX_QUOTE = 4000;

type ByKey = Record<string, string | undefined>;
const without = (map: ByKey, key: string): ByKey => {
  const next = { ...map };
  delete next[key];
  return next;
};
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A question asked in a new side thread has no thread on the server until it is answered. */
function withAskedThreads(problems: Problem[], asks: Ask[]): Problem[] {
  return problems.map((p) => {
    const missing = asks.filter((a) => a.pid === p.id && !p.threads.some((t) => t.id === a.tid));
    if (!missing.length) return p;
    return { ...p, threads: [...p.threads, ...missing.map((a) => ({ id: a.tid, quote: a.quote, messages: [] }))] };
  });
}

const NO_ASKS: Ask[] = [];

type Props = {
  initial: Homework;
  api: HomeworkApi;
  /** Questions asked on an earlier visit that are still waiting for a reply. */
  initialAsks?: Ask[];
};

export default function Workspace({ initial, api, initialAsks = NO_ASKS }: Props) {
  const { locale, t } = useLocale();
  const s = homeworkStrings(locale);
  const navigate = useNavigate();
  const hid = initial.id;

  const [title, setTitle] = useState(initial.title);
  const savedTitle = useRef(initial.title);
  const [problems, setProblems] = useState(() => withAskedThreads(initial.problems, initialAsks));
  const [activeId, setActiveId] = useState(initial.active_problem);
  const [editor, setEditor] = useState<"edit" | "add" | null>(null);
  const [notice, setNotice] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");

  // Keyed by thread, so a reply or an unsent draft stays with its problem when the student moves on.
  const [drafts, setDrafts] = useState<ByKey>({});
  const [pending, setPending] = useState<ByKey>(() =>
    Object.fromEntries(initialAsks.map((a) => [`${a.pid}:${a.tid}`, a.message])),
  );
  const [errors, setErrors] = useState<ByKey>({});
  // problem id -> side thread shown beside the main one
  const [openSide, setOpenSide] = useState<ByKey>(() =>
    Object.fromEntries(initialAsks.filter((a) => a.tid !== MAIN_THREAD).map((a) => [a.pid, a.tid])),
  );
  const [selection, setSelection] = useState<{ text: string; x: number; y: number } | null>(null);

  const index = Math.max(0, problems.findIndex((p) => p.id === activeId));
  const problem = problems[index];
  const doneCount = problems.filter((p) => p.status === "done").length;

  const split = useVerticalSplitPct({
    storageKey: "homework-split-pct", defaultPct: 42, minPct: SPLIT_MIN, maxPct: SPLIT_MAX,
  });

  const changeProblem = useCallback((pid: string, change: (p: Problem) => Problem) => {
    setProblems((list) => list.map((p) => (p.id === pid ? change(p) : p)));
  }, []);

  const saver = useMemo(
    () => createApproachSaver((pid, text, exiting) => api.saveApproach(hid, pid, text, exiting), setSaveState),
    [api, hid],
  );
  useEffect(() => {
    // Phones may drop a background tab without ever sending pagehide.
    const onHidden = () => {
      if (document.visibilityState === "hidden") saver.flushOnExit();
    };
    window.addEventListener("pagehide", saver.flushOnExit);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", saver.flushOnExit);
      document.removeEventListener("visibilitychange", onHidden);
      void saver.flushAll();
    };
  }, [saver]);

  const setApproach = (pid: string, approach: string) => {
    changeProblem(pid, (p) => ({ ...p, approach }));
    saver.queue(pid, approach);
  };

  const goTo = (i: number) => {
    if (i < 0 || i >= problems.length || i === index) return;
    setActiveId(problems[i].id);
    setEditor(null);
    setSelection(null);
    // Only remembers where to resume; failing to save it costs nothing.
    api.update(hid, { active_problem: problems[i].id }).catch(() => {});
  };

  const setStatus = async (status: ProblemStatus) => {
    const { id: pid, status: before } = problem;
    setNotice("");
    changeProblem(pid, (p) => ({ ...p, status }));
    if (status === "done") goTo(nextUnsolved(problems, index));
    try {
      await api.updateProblem(hid, pid, { status });
      notifyHomeworkChanged();
    } catch (e) {
      changeProblem(pid, (p) => ({ ...p, status: before }));
      setNotice(errorMessage(e));
    }
  };

  const alive = useRef(true);
  /** Shows a question's reply or failure when it comes, if this workspace is still open then. */
  const follow = useCallback(async (asked: Ask) => {
    const { pid, tid, message, result } = asked;
    const key = `${pid}:${tid}`;
    try {
      const r = await result;
      if (!alive.current) return;
      // The homework may have been loaded after the server had already stored this reply.
      const has = (list: Message[]) => list.some((m) => m.at === r.messages[0].at && m.text === r.messages[0].text);
      changeProblem(pid, (p) => ({
        ...p,
        // A status the student set meanwhile wins over the one the reply came back with.
        status: p.status === "todo" ? r.status : p.status,
        threads: p.threads.map((t) =>
          t.id === tid && !has(t.messages) ? { ...t, messages: [...t.messages, ...r.messages] } : t,
        ),
      }));
    } catch (e) {
      if (!alive.current) return; // left open, so the next visit gives the question back
      forgetAsk(asked);
      setErrors((m) => ({ ...m, [key]: errorMessage(e) }));
      // Give the question back, unless something else has been typed since.
      setDrafts((m) => (m[key] ? m : { ...m, [key]: message }));
    }
    setPending((m) => without(m, key));
  }, [changeProblem]);

  useEffect(() => {
    alive.current = true;
    for (const asked of initialAsks) void follow(asked);
    return () => {
      alive.current = false;
    };
  }, [initialAsks, follow]);

  const ask = (pid: string, tid: string, quote: string, message: string) => {
    const key = `${pid}:${tid}`;
    setPending((m) => ({ ...m, [key]: message }));
    setErrors((m) => without(m, key));
    setDrafts((m) => without(m, key));
    const asked = startAsk({ hid, pid, tid, quote, message }, async () => {
      await saver.flush(pid); // the tutor reads the approach from the server
      return api.ask(hid, pid, { message, thread_id: tid, quote, locale });
    });
    void follow(asked);
    return asked;
  };

  const voice = useProblemVoice({
    hid,
    problem,
    api,
    beforeCall: (pid) => saver.flush(pid),
    onSpoken: (pid, messages) =>
      changeProblem(pid, (p) => ({
        ...p,
        status: p.status === "todo" ? "in_progress" : p.status,
        threads: p.threads.map((t) => (t.id === MAIN_THREAD ? { ...t, messages: [...t.messages, ...messages] } : t)),
      })),
    onError: (e) => setNotice(errorMessage(e)),
    askWritten: async (pid, question) => {
      if (pending[`${pid}:${MAIN_THREAD}`] !== undefined) return null;
      try {
        const { messages } = await ask(pid, MAIN_THREAD, "", t("voice.writtenRequest", { question })).result;
        return messages.at(-1)?.text ?? null;
      } catch {
        return null; // shown under the conversation, like any failed question
      }
    },
  });

  const openSideThread = (quote: string) => {
    const pid = problem.id;
    const unused = problem.threads.find(
      (t) => t.id !== MAIN_THREAD && !t.messages.length && pending[`${pid}:${t.id}`] === undefined,
    );
    const tid = unused?.id ?? crypto.getRandomValues(new Uint32Array(2)).reduce((id, n) => id + n.toString(36), "s");
    const thread = { id: tid, quote: quote.slice(0, MAX_QUOTE), messages: [] };
    changeProblem(pid, (p) => ({ ...p, threads: [...p.threads.filter((t) => t.id !== tid), thread] }));
    setOpenSide((m) => ({ ...m, [pid]: tid }));
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const deleteSideThread = async (tid: string, saved: boolean) => {
    const pid = problem.id;
    if (saved && !window.confirm(s.confirmDeleteSide)) return;
    try {
      if (saved) await api.removeThread(hid, pid, tid);
      setOpenSide((m) => (m[pid] === tid ? without(m, pid) : m));
      changeProblem(pid, (p) => ({ ...p, threads: p.threads.filter((t) => t.id !== tid) }));
    } catch (e) {
      setNotice(errorMessage(e));
    }
  };

  const pin = (text: string) => {
    const current = problem.approach.trimEnd();
    setApproach(problem.id, current ? `${current}\n\n${text}` : text);
  };

  const saveTitle = async () => {
    const next = title.trim();
    if (!next) return setTitle(savedTitle.current);
    if (next === savedTitle.current) return;
    try {
      await api.update(hid, { title: next });
      savedTitle.current = next;
      notifyHomeworkChanged();
    } catch (e) {
      setNotice(errorMessage(e));
    }
  };

  const deleteProblem = async () => {
    const pid = problem.id;
    if (!window.confirm(s.confirmRemoveProblem(problem.label))) return;
    try {
      await api.removeProblem(hid, pid);
    } catch (e) {
      return setNotice(errorMessage(e));
    }
    saver.drop(pid);
    const rest = problems.filter((p) => p.id !== pid);
    setProblems((list) => list.filter((p) => p.id !== pid));
    setActiveId(rest[Math.min(index, rest.length - 1)].id);
    setEditor(null);
    notifyHomeworkChanged();
  };

  // ---- selecting text in the problem, the approach or a reply offers a side question about it
  const onSelect = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return setSelection(null);
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node instanceof Element ? node : node.parentElement;
    const text = el?.closest("[data-quotable]") ? rangeToMarkdown(range) : "";
    if (!text) return setSelection(null);
    const box = range.getBoundingClientRect();
    setSelection({ text, x: Math.min(box.left, window.innerWidth - 180), y: Math.min(box.bottom + 6, window.innerHeight - 48) });
  };

  // ---- swiping the pinned area changes problem
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    // Wide formulas and text boxes use the same gesture themselves.
    const busy = (e.target as Element).closest(".katex-display, table, pre, textarea, input");
    touch.current = busy || e.touches.length !== 1 ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const from = touch.current;
    touch.current = null;
    if (!from || !window.getSelection()?.isCollapsed) return;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > 2 * Math.abs(dy)) goTo(index + (dx < 0 ? 1 : -1));
  };

  const onSplitKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    split.setPct((v) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v + (e.key === "ArrowDown" ? 4 : -4))));
  };

  const main = problem.threads.find((t) => t.id === MAIN_THREAD) ?? { id: MAIN_THREAD, quote: "", messages: [] };
  const sides = problem.threads.filter((t) => t.id !== MAIN_THREAD);
  const side = sides.find((t) => t.id === openSide[problem.id]);
  const sideTitle = (t: (typeof sides)[number]) => {
    const text = t.messages[0]?.text ?? pending[`${problem.id}:${t.id}`] ?? t.quote;
    return text.replace(/\s+/g, " ").trim();
  };
  // A blank side question is the new one already; a second button of the same name would only repeat it.
  const hasBlankSide = sides.some((t) => !sideTitle(t));
  const threadProps = (tid: string, quote: string) => {
    const key = `${problem.id}:${tid}`;
    return {
      s,
      pending: pending[key],
      error: errors[key],
      draft: drafts[key] ?? "",
      onDraft: (text: string) => setDrafts((m) => ({ ...m, [key]: text })),
      onSend: (text: string) => {
        voice.call.interrupt();
        ask(problem.id, tid, quote, text);
      },
      onPin: pin,
    };
  };
  const hasNext = nextUnsolved(problems, index) >= 0;

  return (
    <div className="hw-ws" onMouseUp={() => setTimeout(onSelect)} onKeyUp={onSelect} onTouchEnd={() => setTimeout(onSelect)}>
      <header className="hw-head">
        <button type="button" className="hw-link" onClick={() => navigate("/homework")}>‹ {s.back}</button>
        <input
          className="hw-title"
          value={title}
          maxLength={200}
          aria-label={s.rename}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void saveTitle()}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && e.currentTarget.blur()}
        />
        <span className="hw-muted">{s.solvedOf(doneCount, problems.length)}</span>
      </header>

      <div className="hw-nav">
        <button type="button" className="hw-arrow" disabled={index === 0} onClick={() => goTo(index - 1)} aria-label={s.prev} title={s.prev}>‹</button>
        <nav className="hw-pills" aria-label={s.problems}>
          {problems.map((p, i) => (
            <button
              type="button"
              key={p.id}
              className={`hw-pill hw-pill--${p.status}`}
              aria-current={i === index ? "step" : undefined}
              aria-label={s.problem(p.label)}
              onClick={() => goTo(i)}
            >
              {p.status === "done" ? "✓ " : ""}{p.label}
            </button>
          ))}
          <button type="button" className="hw-pill hw-pill--add" onClick={() => setEditor("add")} aria-label={s.addProblem} title={s.addProblem}>+</button>
        </nav>
        <button type="button" className="hw-arrow" disabled={index === problems.length - 1} onClick={() => goTo(index + 1)} aria-label={s.next} title={s.next}>›</button>
        {problem.status === "done" ? (
          <button type="button" className="hw-btn" onClick={() => void setStatus("in_progress")}>{s.reopen}</button>
        ) : (
          <button type="button" className="hw-btn hw-btn--primary" onClick={() => void setStatus("done")}>
            {hasNext ? s.solveNext : s.solve}
          </button>
        )}
      </div>

      {doneCount === problems.length ? <p className="hw-all-done" role="status">{s.allSolved}</p> : null}
      {notice ? <p className="hw-error" role="alert">{notice}</p> : null}

      <div className="hw-split" ref={split.containerRef}>
        <div
          className="hw-top"
          style={{ flexBasis: `${split.pct}%` }}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {editor === "add" ? (
            <ProblemEditor
              key="add"
              s={s}
              initial={{ label: "", statement: "" }}
              onCancel={() => setEditor(null)}
              onSave={async (value) => {
                const added = await api.addProblem(hid, value);
                setProblems((list) => [...list, added]);
                setActiveId(added.id);
                setEditor(null);
                notifyHomeworkChanged();
              }}
            />
          ) : editor === "edit" ? (
            <ProblemEditor
              key={problem.id}
              s={s}
              initial={problem}
              onCancel={() => setEditor(null)}
              onDelete={problems.length > 1 ? () => void deleteProblem() : undefined}
              onSave={async (value) => {
                const { label, statement } = await api.updateProblem(hid, problem.id, value);
                changeProblem(problem.id, (p) => ({ ...p, label, statement }));
                setEditor(null);
              }}
            />
          ) : (
            <StatementPane key={problem.id} s={s} api={api} homeworkId={hid} problem={problem} onEdit={() => setEditor("edit")} />
          )}
          <ApproachPane
            key={`approach-${problem.id}`}
            s={s}
            text={problem.approach}
            saveState={saveState}
            onChange={(text) => setApproach(problem.id, text)}
            onFlush={() => void saver.flushAll()}
          />
        </div>

        <div
          className="hw-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label={s.resize}
          aria-valuenow={Math.round(split.pct)}
          aria-valuemin={SPLIT_MIN}
          aria-valuemax={SPLIT_MAX}
          title={s.resize}
          tabIndex={0}
          onPointerDown={split.onResizeStart}
          onMouseDown={(e) => e.preventDefault()} // or dragging would select text
          onKeyDown={onSplitKey}
        />

        <div className="hw-bottom">
          <div className="hw-tabs">
            <button
              type="button"
              className="hw-chip"
              aria-pressed={!side}
              onClick={() => setOpenSide((m) => without(m, problem.id))}
            >
              {s.mainThread}
            </button>
            {sides.map((t) => (
              <button
                type="button"
                key={t.id}
                className="hw-chip hw-chip--side"
                aria-pressed={t.id === side?.id}
                title={sideTitle(t) || s.sideThread}
                onClick={() => setOpenSide((m) => ({ ...m, [problem.id]: t.id }))}
              >
                {sideTitle(t) || s.sideThread}
              </button>
            ))}
            {hasBlankSide ? null : (
              <button type="button" className="hw-chip hw-chip--new" onClick={() => openSideThread("")}>+ {s.newSide}</button>
            )}
          </div>
          <div className={`hw-threads${side ? " has-side" : ""}`}>
            <ThreadPane
              key={`${problem.id}:main`}
              {...threadProps(MAIN_THREAD, "")}
              thread={main}
              side={false}
              voice={voice}
              onAskAbout={openSideThread}
            />
            {side ? (
              <ThreadPane
                key={`${problem.id}:${side.id}`}
                {...threadProps(side.id, side.quote)}
                thread={side}
                side
                header={
                  <header className="hw-pane-head">
                    <h2>{s.sideThread}</h2>
                    <button
                      type="button"
                      className="hw-link hw-link--danger"
                      aria-label={s.deleteSide}
                      title={s.deleteSide}
                      disabled={pending[`${problem.id}:${side.id}`] !== undefined}
                      onClick={() => void deleteSideThread(side.id, side.messages.length > 0)}
                    >
                      ✕
                    </button>
                    <button type="button" className="hw-link" onClick={() => setOpenSide((m) => without(m, problem.id))}>
                      {s.closeSide}
                    </button>
                  </header>
                }
              />
            ) : null}
          </div>
        </div>
      </div>

      {selection ? (
        <button
          type="button"
          className="hw-btn hw-btn--primary hw-ask-selection"
          style={{ left: selection.x, top: selection.y }}
          // Pressing it must not clear the selection, nor let the workspace re-read it.
          onMouseDown={(e) => e.preventDefault()}
          onMouseUp={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          onClick={() => openSideThread(selection.text)}
        >
          {s.askAbout}
        </button>
      ) : null}
    </div>
  );
}
