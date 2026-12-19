import { useEffect, useState, type FormEvent } from "react";
import MarkdownMessage from "../MarkdownMessage";
import type { HomeworkApi, Problem } from "./api";
import type { SaveState } from "./approachSaver";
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

export function ApproachPane({
  s, text, saveState, onChange, onFlush,
}: {
  s: HomeworkStrings;
  text: string;
  saveState: SaveState;
  onChange: (text: string) => void;
  onFlush: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const showEditor = editing || !text.trim();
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
            // Keep focus where it is: the textarea's blur would close the editor, and this click reopen it.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? s.done : s.edit}
          </button>
        ) : null}
      </header>
      {showEditor ? (
        <textarea
          className="hw-approach-input"
          value={text}
          placeholder={s.approachPlaceholder}
          aria-label={s.approach}
          maxLength={40000}
          autoFocus={editing}
          onFocus={() => setEditing(true)}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            setEditing(false);
            onFlush();
          }}
        />
      ) : (
        <div className="hw-pane-body" data-quotable onDoubleClick={() => setEditing(true)}>
          <MarkdownMessage>{text}</MarkdownMessage>
        </div>
      )}
    </section>
  );
}
