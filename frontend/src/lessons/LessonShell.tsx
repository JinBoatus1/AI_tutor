import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BlockMath, InlineMath } from "react-katex";
import "katex/dist/katex.min.css";
import "./Lesson.css";

/* ------------------------------------------------------------------ math */

export function M({ children }: { children: string }) {
  return <InlineMath math={children} />;
}

export function Eq({ children, note }: { children: string; note?: ReactNode }) {
  return (
    <div className="ls-eq">
      <BlockMath math={children} />
      {note ? <div className="ls-eq-note">{note}</div> : null}
    </div>
  );
}

/* -------------------------------------------------------------- callouts */

const CALLOUT_LABEL = {
  key: "Keep this",
  why: "Why it matters",
  trap: "Exam trap",
  theorem: "Theorem",
  notes: "In the lecture notes",
} as const;

export function Callout({
  kind,
  title,
  children,
}: {
  kind: keyof typeof CALLOUT_LABEL;
  title?: string;
  children: ReactNode;
}) {
  return (
    <aside className={`ls-callout ls-callout--${kind}`}>
      <div className="ls-callout-tag">{title ?? CALLOUT_LABEL[kind]}</div>
      <div className="ls-callout-body">{children}</div>
    </aside>
  );
}

export function Figure({ title, caption, children }: { title: string; caption?: ReactNode; children: ReactNode }) {
  return (
    <figure className="ls-figure">
      <div className="ls-figure-head">{title}</div>
      <div className="ls-figure-body">{children}</div>
      {caption ? <figcaption className="ls-figure-caption">{caption}</figcaption> : null}
    </figure>
  );
}

/* ------------------------------------------------------------- checkpoint */

interface LessonCtx {
  passed: Set<string>;
  pass: (id: string) => void;
  /** Where a passed check leads: the next section, or null if the check opens nothing. */
  nextAfter: (id: string) => { title: string; go: () => void } | null;
  openNotes?: (lecturePage: number) => void;
  askTutor?: (question: string) => void;
}

const Ctx = createContext<LessonCtx | null>(null);

function useLesson(): LessonCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("Lesson parts must be inside <LessonShell>");
  return c;
}

export interface CheckChoice {
  text: ReactNode;
  correct?: boolean;
  feedback: ReactNode;
}

/** A quick check at the end of a section: pick an answer, get feedback, retry until right. Passing opens the next section. */
export function Checkpoint({ id, prompt, choices }: { id: string; prompt: ReactNode; choices: CheckChoice[] }) {
  const { passed, pass, nextAfter } = useLesson();
  const [picked, setPicked] = useState<number | null>(null);
  const done = passed.has(id);
  const choice = picked === null ? null : choices[picked];
  const next = done ? nextAfter(id) : null;

  return (
    <fieldset className={"ls-check" + (done ? " ls-check--passed" : "")}>
      <legend>Quick check</legend>
      <div className="ls-check-prompt">{prompt}</div>
      <div className="ls-check-answers">
        {choices.map((c, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={picked === i}
            className={
              "ls-check-answer" +
              (picked === i ? (c.correct ? " ls-check-answer--right" : " ls-check-answer--wrong") : "")
            }
            onClick={() => {
              setPicked(i);
              if (c.correct) pass(id);
            }}
          >
            {c.text}
          </button>
        ))}
      </div>
      <div className="ls-check-feedback" aria-live="polite">
        {choice ? (
          <>
            <strong>{choice.correct ? "Correct. " : "Not quite. "}</strong>
            {choice.feedback}
            {choice.correct || done ? null : " Pick another answer to try again."}
          </>
        ) : done ? (
          <span>Passed earlier. Try the others if you like.</span>
        ) : (
          <span>{nextAfter(id) ? "Answer correctly to open the next section." : "Choose an answer to check this section."}</span>
        )}
      </div>
      {next ? (
        <button type="button" className="ls-practice-btn ls-check-next" onClick={next.go}>
          Next: {next.title}
        </button>
      ) : null}
    </fieldset>
  );
}

/* --------------------------------------------------------------- practice */

/** A wrong answer a student is likely to give, and what to tell them. */
export interface PracticeMistake {
  value: number;
  feedback: ReactNode;
}

/** Reads "0.0987", "0,0987", "51%" or " 51 " as a number; anything else is null. */
export function parseAnswer(raw: string): number | null {
  const t = raw.trim().replace(/%$/, "").replace(",", ".").trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return Number(t);
}

type PracticeState =
  | { kind: "idle" }
  | { kind: "unreadable" }
  | { kind: "right" }
  | { kind: "mistake"; feedback: ReactNode }
  | { kind: "wrong" };

/**
 * A practice problem with a numeric answer. A recognised mistake gets its own explanation,
 * any other wrong answer gets the hint, and the worked solution opens after a first try.
 */
export function PracticeProblem({
  id,
  label,
  prompt,
  unit,
  answer,
  tolerance,
  mistakes = [],
  hint,
  solution,
  rightFeedback,
}: {
  id: string;
  label: string;
  prompt: ReactNode;
  unit?: string;
  answer: number;
  tolerance: number;
  mistakes?: PracticeMistake[];
  hint: ReactNode;
  solution: ReactNode;
  rightFeedback: ReactNode;
}) {
  const { passed, pass } = useLesson();
  const [value, setValue] = useState("");
  const [state, setState] = useState<PracticeState>({ kind: "idle" });
  const [tries, setTries] = useState(0);
  const [showSolution, setShowSolution] = useState(false);
  const done = passed.has(id);

  const check = () => {
    const x = parseAnswer(value);
    if (x === null) {
      setState({ kind: "unreadable" });
      return;
    }
    setTries((n) => n + 1);
    if (Math.abs(x - answer) <= tolerance) {
      setState({ kind: "right" });
      pass(id);
      return;
    }
    const m = mistakes.find((mk) => Math.abs(x - mk.value) <= tolerance);
    setState(m ? { kind: "mistake", feedback: m.feedback } : { kind: "wrong" });
  };

  return (
    <fieldset className={"ls-check ls-practice" + (done ? " ls-check--passed" : "")} data-onboarding="lesson-practice">
      <legend>{label}</legend>
      <div className="ls-check-prompt">{prompt}</div>
      <form
        className="ls-practice-row"
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <input
          className="ls-practice-input"
          inputMode="decimal"
          aria-label={`Answer to ${label}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Your answer"
        />
        {unit ? <span className="ls-practice-unit">{unit}</span> : null}
        <button type="submit" className="ls-practice-btn" disabled={!value.trim()}>
          Check
        </button>
        {tries > 0 || done ? (
          <button type="button" className="ls-practice-btn ls-practice-btn--quiet" onClick={() => setShowSolution((v) => !v)}>
            {showSolution ? "Hide solution" : "Show solution"}
          </button>
        ) : null}
      </form>
      <div
        className={
          "ls-check-feedback" +
          (state.kind === "right" ? " ls-practice-fb--right" : state.kind === "mistake" || state.kind === "wrong" ? " ls-practice-fb--wrong" : "")
        }
        aria-live="polite"
      >
        {state.kind === "right" ? (
          <>
            <strong>Correct. </strong>
            {rightFeedback}
          </>
        ) : state.kind === "mistake" ? (
          <>
            <strong>Not quite. </strong>
            {state.feedback}
          </>
        ) : state.kind === "wrong" ? (
          <>
            <strong>Not quite. </strong>
            {hint}
          </>
        ) : state.kind === "unreadable" ? (
          <span>Enter a number, for example 0.12.</span>
        ) : done ? (
          <span>Solved earlier. Try it again if you like.</span>
        ) : (
          <span>Work it out, then enter a number to check it.</span>
        )}
      </div>
      {showSolution ? <div className="ls-practice-solution">{solution}</div> : null}
    </fieldset>
  );
}

/* -------------------------------------------------------------- ask tutor */

/**
 * A sample question for the tutor chat beside the lesson. The tutor answers with this
 * lecture's notes in hand; `where` says where in the notes the answer lives.
 */
export function AskTutor({ question, where }: { question: string; where: ReactNode }) {
  const { askTutor } = useLesson();
  const [asked, setAsked] = useState(false);
  return (
    <div className="ls-ask" data-onboarding="lesson-ask">
      <div className="ls-ask-head">Example question</div>
      <blockquote className="ls-ask-question">{question}</blockquote>
      <div className="ls-ask-row">
        {askTutor ? (
          <button
            type="button"
            className="ls-practice-btn"
            onClick={() => {
              askTutor(question);
              setAsked(true);
            }}
          >
            {asked ? "Ask again" : "Ask the tutor"}
          </button>
        ) : null}
        <span className="ls-ask-status" aria-live="polite">
          {asked ? "Sent. The answer appears in the chat panel." : null}
        </span>
      </div>
      <div className="ls-ask-where">{where}</div>
    </div>
  );
}

/** A link that opens the lecture notes at a page of this lecture. */
export function NotesLink({ page, children }: { page: number; children: ReactNode }) {
  const { openNotes } = useLesson();
  if (!openNotes) return <>{children}</>;
  return (
    <button type="button" className="ls-notes-link" onClick={() => openNotes(page)}>
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ shell */

export interface LessonSectionDef {
  id: string;
  title: string;
  body: ReactNode;
  /** The quick check that must be passed before the next section opens. */
  gate?: string;
  /** Other checks in this section. They count as progress but hold nothing back. */
  practice?: string[];
}

function loadPassed(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * A full-page lesson: sticky progress header, numbered sections, quick checks,
 * and a floating pager. Sections open one at a time, as their quick checks are passed
 * (`unlockAll` opens them all: for instructors and the guided tour). Progress is kept per browser.
 */
export function LessonShell({
  storageKey,
  kicker,
  title,
  intro,
  sections,
  onOpenNotes,
  onAskTutor,
  onSectionChange,
  unlockAll = false,
}: {
  storageKey: string;
  kicker: string;
  title: string;
  intro: ReactNode;
  sections: LessonSectionDef[];
  onOpenNotes?: (lecturePage: number) => void;
  onAskTutor?: (question: string) => void;
  onSectionChange?: (title: string) => void;
  unlockAll?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);
  const [current, setCurrent] = useState(0);
  const [passed, setPassed] = useState(() => loadPassed(storageKey));

  const pass = useCallback(
    (id: string) =>
      setPassed((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev).add(id);
        try {
          localStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {
          /* private mode: progress simply is not remembered */
        }
        return next;
      }),
    [storageKey],
  );
  const firstGate = sections.findIndex((s) => s.gate && !passed.has(s.gate));
  const openCount = unlockAll || firstGate < 0 ? sections.length : firstGate + 1;

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const onScroll = () => {
      const top = root.getBoundingClientRect().top;
      const line = top + root.clientHeight * 0.3;
      let idx = 0;
      sectionRefs.current.forEach((el, i) => {
        if (el && el.getBoundingClientRect().top <= line) idx = i;
      });
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) idx = openCount - 1;
      setCurrent(idx);
    };
    onScroll();
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [openCount]);

  const goTo = useCallback((i: number) => {
    const root = scrollRef.current;
    const el = sectionRefs.current[i];
    if (!root || !el) return;
    const offset = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 96;
    root.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
  }, []);

  const ctx = useMemo<LessonCtx>(
    () => ({
      passed,
      pass,
      nextAfter: (id) => {
        const i = sections.findIndex((s) => s.gate === id);
        return i >= 0 && i + 1 < sections.length ? { title: sections[i + 1].title, go: () => goTo(i + 1) } : null;
      },
      openNotes: onOpenNotes,
      askTutor: onAskTutor,
    }),
    [passed, pass, sections, goTo, onOpenNotes, onAskTutor],
  );

  const currentTitle = sections[current]?.title;
  useEffect(() => {
    if (currentTitle) onSectionChange?.(currentTitle);
  }, [currentTitle, onSectionChange]);

  const checkIds = sections.flatMap((s) => [...(s.gate ? [s.gate] : []), ...(s.practice ?? [])]);
  const passedCount = checkIds.filter((id) => passed.has(id)).length;
  const pct = Math.round(((current + 1) / sections.length) * 100);

  return (
    <Ctx.Provider value={ctx}>
      <div className="ls-root" ref={scrollRef}>
        <header className="ls-progress">
          <div className="ls-progress-title">{title}</div>
          <div className="ls-progress-meta">
            <span>
              Section {current + 1}/{sections.length} · {pct}%
            </span>
            {checkIds.length ? (
              <span className={passedCount === checkIds.length ? "ls-progress-done" : undefined}>
                {passedCount}/{checkIds.length} checks passed
              </span>
            ) : null}
          </div>
          <div className="ls-progress-track" aria-hidden>
            <div className="ls-progress-bar" style={{ width: `${pct}%` }} />
          </div>
        </header>

        <article className="ls-main">
          <p className="ls-kicker">{kicker}</p>
          <h1 className="ls-title">{title}</h1>
          <div className="ls-intro">{intro}</div>
          <nav className="ls-toc" aria-label="Lesson sections" data-onboarding="lesson-toc">
            {sections.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={"ls-toc-item" + (i === current ? " ls-toc-item--active" : "")}
                disabled={i >= openCount}
                title={i >= openCount ? "Pass the quick checks before this section to open it" : undefined}
                onClick={() => goTo(i)}
              >
                <span className="ls-toc-num">{i + 1}</span>
                {s.title}
              </button>
            ))}
          </nav>

          {sections.slice(0, openCount).map((s, i) => (
            <section
              key={s.id}
              id={`ls-${s.id}`}
              className="ls-section"
              ref={(el) => {
                sectionRefs.current[i] = el;
              }}
            >
              <h2 className="ls-h2">
                <span className="ls-h2-num">{i + 1}.</span> {s.title}
              </h2>
              {s.body}
            </section>
          ))}
          {openCount < sections.length ? (
            <p className="ls-locked">
              Next is section {openCount + 1}, <strong>{sections[openCount].title}</strong>. Pass the quick check above to open it.
            </p>
          ) : null}
        </article>

        <div className="ls-pager" role="group" aria-label="Section pager">
          <button type="button" aria-label="Previous section" disabled={current <= 0} onClick={() => goTo(current - 1)}>
            ‹
          </button>
          <span>
            {current + 1} / {sections.length}
          </span>
          <button
            type="button"
            aria-label="Next section"
            disabled={current >= openCount - 1}
            onClick={() => goTo(current + 1)}
          >
            ›
          </button>
        </div>
      </div>
    </Ctx.Provider>
  );
}
