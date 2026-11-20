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
  register: (id: string) => void;
  openNotes?: (lecturePage: number) => void;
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

/** A quick check at the end of a section: pick an answer, get feedback, retry until right. */
export function Checkpoint({ id, prompt, choices }: { id: string; prompt: ReactNode; choices: CheckChoice[] }) {
  const { passed, pass, register } = useLesson();
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => register(id), [id, register]);
  const done = passed.has(id);
  const choice = picked === null ? null : choices[picked];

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
          </>
        ) : done ? (
          <span>Passed earlier. Try the others if you like.</span>
        ) : (
          <span>Choose an answer to check this section.</span>
        )}
      </div>
    </fieldset>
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
 * and a floating pager. Progress (passed checks) is kept per browser.
 */
export function LessonShell({
  storageKey,
  kicker,
  title,
  intro,
  sections,
  onOpenNotes,
}: {
  storageKey: string;
  kicker: string;
  title: string;
  intro: ReactNode;
  sections: LessonSectionDef[];
  onOpenNotes?: (lecturePage: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);
  const [current, setCurrent] = useState(0);
  const [passed, setPassed] = useState(() => loadPassed(storageKey));
  const [checkIds, setCheckIds] = useState<string[]>([]);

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
  const register = useCallback(
    (id: string) => setCheckIds((ids) => (ids.includes(id) ? ids : [...ids, id])),
    [],
  );
  const ctx = useMemo(() => ({ passed, pass, register, openNotes: onOpenNotes }), [passed, pass, register, onOpenNotes]);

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
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) idx = sections.length - 1;
      setCurrent(idx);
    };
    onScroll();
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [sections.length]);

  const goTo = (i: number) => {
    const root = scrollRef.current;
    const el = sectionRefs.current[i];
    if (!root || !el) return;
    const offset = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 96;
    root.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
  };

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
          <nav className="ls-toc" aria-label="Lesson sections">
            {sections.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={"ls-toc-item" + (i === current ? " ls-toc-item--active" : "")}
                onClick={() => goTo(i)}
              >
                <span className="ls-toc-num">{i + 1}</span>
                {s.title}
              </button>
            ))}
          </nav>

          {sections.map((s, i) => (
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
            disabled={current >= sections.length - 1}
            onClick={() => goTo(current + 1)}
          >
            ›
          </button>
        </div>
      </div>
    </Ctx.Provider>
  );
}
