import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useLocale } from "../i18n/LocaleContext";
import { getTextbookLinkLabel, readSelectedTextbookId } from "../learningTextbooks";
import { saveCourseRelease, useCourseRelease, type CourseRelease, type LectureRelease, type LectureState } from "./api";
import { releaseText } from "./strings";
import "./LectureRelease.css";

/** ISO time -> the value a datetime-local input takes, in the instructor's own time zone. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** /course-release: an instructor chooses which lectures students can open, and when. */
export default function LectureReleasePage() {
  const { locale } = useLocale();
  const s = releaseText(locale);
  const { loading } = useAuth();
  const [bookId] = useState(() => readSelectedTextbookId());
  const { release, failed, canManage } = useCourseRelease(bookId);

  return (
    <div className="rel-page">
      <Link className="rel-back" to="/learning">
        ‹ {s.back}
      </Link>
      <p className="rel-kicker">{getTextbookLinkLabel(bookId)}</p>
      <h1 className="rel-title">{s.title}</h1>
      {loading || (!release && !failed) ? (
        <p className="rel-note">{s.loading}</p>
      ) : !release ? (
        <p className="rel-note rel-note--error">{s.failed}</p>
      ) : !canManage ? (
        <p className="rel-note">{s.noAccess}</p>
      ) : (
        <ReleaseForm key={bookId} release={release} />
      )}
    </div>
  );
}

function ReleaseForm({ release }: { release: CourseRelease }) {
  const { locale } = useLocale();
  const s = releaseText(locale);
  const { token } = useAuth();
  const [rows, setRows] = useState<LectureRelease[]>(release.lectures);
  const [through, setThrough] = useState(release.lectures[0]?.id ?? "");
  const [status, setStatus] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  const edit = (next: LectureRelease[]) => {
    setRows(next);
    setStatus("dirty");
    setError(null);
  };
  const change = (id: string, patch: Partial<LectureRelease>) =>
    edit(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const openThrough = () => {
    const last = rows.findIndex((r) => r.id === through);
    edit(rows.map((r, i) => ({ ...r, state: i <= last ? "open" : "closed", opens_at: null })));
  };
  const save = async () => {
    if (rows.some((r) => r.state === "scheduled" && !r.opens_at)) {
      setError(s.needDate);
      return;
    }
    setStatus("saving");
    setError(null);
    try {
      setRows((await saveCourseRelease(release.book_id, token, rows)).lectures);
      setStatus("saved");
    } catch (e) {
      setStatus("dirty");
      setError((e as Error).message);
    }
  };

  return (
    <>
      <p className="rel-intro">{s.intro}</p>
      <div className="rel-bulk">
        <label>
          {s.openThrough}{" "}
          <select value={through} onChange={(e) => setThrough(e.target.value)}>
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="rel-btn" onClick={openThrough}>
          {s.apply}
        </button>
      </div>
      <ul className="rel-list">
        {rows.map((r) => (
          <li key={r.id} className={`rel-row rel-row--${r.state}`}>
            <span className="rel-name">{r.title}</span>
            <span className="rel-controls">
              {r.state === "scheduled" ? (
                <input
                  type="datetime-local"
                  aria-label={`${s.date}: ${r.title}`}
                  value={toLocalInput(r.opens_at)}
                  onChange={(e) =>
                    change(r.id, { opens_at: e.target.value ? new Date(e.target.value).toISOString() : null })
                  }
                />
              ) : null}
              <select
                aria-label={`${s.status}: ${r.title}`}
                value={r.state}
                onChange={(e) => change(r.id, { state: e.target.value as LectureState })}
              >
                <option value="open">{s.open}</option>
                <option value="closed">{s.closed}</option>
                <option value="scheduled">{s.scheduled}</option>
              </select>
            </span>
          </li>
        ))}
      </ul>
      <div className="rel-save">
        <span className={error ? "rel-note--error" : undefined} role="status">
          {error ?? (status === "dirty" ? s.unsaved : status === "saved" ? s.saved : "")}
        </span>
        <button
          type="button"
          className="rel-btn rel-btn--primary"
          disabled={status !== "dirty"}
          onClick={() => void save()}
        >
          {status === "saving" ? s.saving : s.save}
        </button>
      </div>
    </>
  );
}
