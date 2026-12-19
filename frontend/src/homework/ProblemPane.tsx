import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import MarkdownMessage from "../MarkdownMessage";
import type { HomeworkApi, Problem } from "./api";
import type { SaveState } from "./approachSaver";
import { caretFromClick, splitBlocks } from "./blocks";
import type { HomeworkStrings } from "./strings";

function PageImage({ api, homeworkId, page, alt }: { api: HomeworkApi; homeworkId: string; page: number; alt: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let objectUrl = "";
    let cancelled = false;
    api.page(homeworkId, page).then(
      (blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, homeworkId, page]);
  if (url) return <img className="hw-page" src={url} alt={alt} />;
  return <p className="hw-muted">{failed ? `${alt} ✕` : "…"}</p>;
}

/** Form for a problem's number and text; used to correct one the split got wrong, or add one. */
export function ProblemEditor({
  s, initial, onSave, onCancel, onDelete,
}: {
  s: HomeworkStrings;
  initial: { label: string; statement: string };
  onSave: (value: { label: string; statement: string }) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const [label, setLabel] = useState(initial.label);
  const [statement, setStatement] = useState(initial.statement);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave({ label: label.trim(), statement: statement.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <form className="hw-editor" onSubmit={submit}>
      <label>
        {s.numberLabel}
        <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <label className="hw-editor-text">
        {s.statementLabel}
        <textarea autoFocus value={statement} maxLength={20000} onChange={(e) => setStatement(e.target.value)} />
      </label>
      {error ? <p className="hw-error" role="alert">{error}</p> : null}
      <div className="hw-row">
        <button type="submit" className="hw-btn hw-btn--primary" disabled={busy || !statement.trim()}>{s.save}</button>
        <button type="button" className="hw-btn" onClick={onCancel}>{s.cancel}</button>
        {onDelete ? (
          <button type="button" className="hw-link hw-link--danger" onClick={onDelete}>{s.removeProblem}</button>
        ) : null}
      </div>
    </form>
  );
}

export function StatementPane({
  s, api, homeworkId, problem, onEdit,
}: {
  s: HomeworkStrings;
  api: HomeworkApi;
  homeworkId: string;
  problem: Problem;
  onEdit: () => void;
}) {
  // A problem that needs its figure shows the page without being asked.
  const [showPages, setShowPages] = useState(problem.has_figure);
  return (
    <section className="hw-pane" aria-label={s.problem(problem.label)}>
      <header className="hw-pane-head">
        <h2>{s.problem(problem.label)}</h2>
        {problem.pages.length > 0 ? (
          <button type="button" className="hw-link" aria-expanded={showPages} onClick={() => setShowPages((v) => !v)}>
            {showPages ? s.hideOriginal : s.original}
          </button>
        ) : null}
        <button type="button" className="hw-link" onClick={onEdit}>{s.edit}</button>
      </header>
      <div className="hw-pane-body">
        <div data-quotable>
          <MarkdownMessage>{problem.statement}</MarkdownMessage>
        </div>
        {showPages
          ? problem.pages.map((n) => (
              <PageImage key={n} api={api} homeworkId={homeworkId} page={n} alt={s.pageAlt(n)} />
            ))
          : null}
      </div>
    </section>
  );
}

/** The text around the part being edited. Both empty: the whole text is. */
interface Edit { before: string; after: string; caret?: number }

/** A text box as tall as its text, standing in for one rendered paragraph. */
function BlockInput({ value, caret, label, onChange, onBlur }: {
  value: string;
  caret?: number;
  label: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // Lines wrap differently when the pane gets wider, as when the sidebar collapses.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [value]);
  useLayoutEffect(() => {
    ref.current?.focus();
    if (caret !== undefined) ref.current?.setSelectionRange(caret, caret);
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [caret]);
  return (
    <textarea
      ref={ref}
      className="hw-block-input"
      rows={1}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) e.currentTarget.blur();
      }}
      onBlur={onBlur}
    />
  );
}

export function ApproachPane({
  s, text, saveState, onChange, onFlush,
}: {
  s: HomeworkStrings;
  text: string;
  saveState: SaveState;
  onChange: (text: string) => void;
  onFlush: () => void;
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  // Pressing on another paragraph blurs the open one. Closing it there and then would move the page
  // under the pointer, so the click that follows does it.
  const pressing = useRef(false);
  /** What Clear removed, offered back while the notes are still empty. */
  const [cleared, setCleared] = useState("");

  // If the text changed elsewhere (a reply was pinned), the edited part may no longer be where it was.
  const open =
    edit && text.length >= edit.before.length + edit.after.length
      && text.startsWith(edit.before) && text.endsWith(edit.after) ? edit : null;
  const whole = !text.trim() || (open !== null && !open.before && !open.after);
  const value = open ? text.slice(open.before.length, text.length - open.after.length) : "";

  /** The text once the open paragraph is closed: one that was emptied leaves no gap behind. */
  const close = () => {
    setEdit(null);
    if (!open || value.trim() || (!open.before && !open.after)) return text;
    const tidy = [open.before.trimEnd(), open.after.replace(/^\s*\n/, "")].filter((part) => part.trim()).join("\n\n");
    onChange(tidy);
    return tidy;
  };

  const replaceAll = (next: string) => {
    setCleared(text);
    setEdit(null);
    onChange(next);
    onFlush();
  };

  const onBodyClick = (e: MouseEvent<HTMLElement>) => {
    pressing.current = false;
    const target = e.target as Element;
    if (target.closest("a, textarea") || !window.getSelection()?.isCollapsed) return;
    const hit = target.closest<HTMLElement>("[data-start]");
    const source = hit ? text.slice(Number(hit.dataset.start), Number(hit.dataset.end)) : "";
    const now = close();
    onFlush();
    const last = splitBlocks(now).at(-1);
    // Below the text: carry on from its last paragraph. An emptied paragraph shifts the ones after it.
    const shift = hit && open && Number(hit.dataset.start) >= open.before.length ? now.length - text.length : 0;
    const start = hit ? Number(hit.dataset.start) + shift : last?.start;
    const end = hit ? Number(hit.dataset.end) + shift : last?.end;
    if (start === undefined || end === undefined) return;
    const caret = hit ? caretFromClick(source, e.clientX, e.clientY) : end - start;
    setEdit({ before: now.slice(0, start), after: now.slice(end), caret });
  };

  const blocks = (part: string, offset: number) =>
    splitBlocks(part).map((b) => (
      <div key={offset + b.start} className="hw-block" data-start={offset + b.start} data-end={offset + b.end}>
        <MarkdownMessage>{part.slice(b.start, b.end)}</MarkdownMessage>
      </div>
    ));

  return (
    <section className="hw-pane" aria-label={s.approach}>
      <header className="hw-pane-head">
        <h2>{s.approach}</h2>
        {saveState === "error" ? (
          <button type="button" className="hw-link hw-link--danger" onClick={onFlush}>{s.notSaved}</button>
        ) : text.trim() ? (
          <span className="hw-muted" role="status">{saveState === "saving" ? s.saving : s.saved}</span>
        ) : null}
        {text.trim() ? (
          <button
            type="button"
            className="hw-link"
            // Keep focus where it is: the text box's blur would close it, and this click reopen it.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!open) return setEdit({ before: "", after: "" });
              close();
              onFlush();
            }}
          >
            {open ? s.done : s.editAll}
          </button>
        ) : null}
        {text.trim() ? (
          <button
            type="button"
            className="hw-link hw-link--danger"
            title={s.clearHint}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => replaceAll("")}
          >
            {s.clear}
          </button>
        ) : cleared ? (
          <button type="button" className="hw-link" onMouseDown={(e) => e.preventDefault()} onClick={() => replaceAll(cleared)}>
            {s.undoClear}
          </button>
        ) : null}
      </header>
      {whole ? (
        <textarea
          className="hw-approach-input"
          value={text}
          placeholder={s.approachPlaceholder}
          aria-label={s.approach}
          maxLength={40000}
          autoFocus={open !== null}
          onFocus={() => setEdit((v) => v ?? { before: "", after: "" })}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            setEdit(null);
            onFlush();
          }}
        />
      ) : (
        <div
          className="hw-pane-body hw-approach-body"
          data-quotable
          title={open ? undefined : s.clickToEdit}
          onPointerDown={(e) => {
            pressing.current = !(e.target as Element).closest("textarea");
          }}
          onPointerCancel={() => {
            pressing.current = false;
          }}
          onClick={onBodyClick}
        >
          {open ? (
            <>
              {blocks(open.before, 0)}
              <BlockInput
                key={`edit-${open.before.length}`}
                value={value}
                caret={open.caret}
                label={s.approach}
                onChange={(v) => onChange(open.before + v + open.after)}
                onBlur={() => {
                  if (!pressing.current) close();
                  onFlush();
                }}
              />
              {blocks(open.after, text.length - open.after.length)}
            </>
          ) : blocks(text, 0)}
        </div>
      )}
    </section>
  );
}
