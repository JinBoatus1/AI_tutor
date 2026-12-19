import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useLocale } from "../i18n/LocaleContext";
import { MAX_UPLOAD_MB, notifyHomeworkChanged, useHomeworkApi, type Homework } from "./api";
import { answeredCount, openAsks, type Ask } from "./asks";
import { homeworkStrings } from "./strings";
import { useDragOrder } from "./useDragOrder";
import { useHomeworkList } from "./useHomeworkList";
import Workspace from "./Workspace";
import "./Homework.css";

const ACCEPT = ".pdf,.png,.jpg,.jpeg";

export default function HomeworkPage() {
  const { homeworkId } = useParams();
  const { userKey } = useHomeworkApi();
  return homeworkId ? <OpenHomework key={`${homeworkId}:${userKey}`} id={homeworkId} /> : <HomeworkHome />;
}

function OpenHomework({ id }: { id: string }) {
  const { locale } = useLocale();
  const s = homeworkStrings(locale);
  const navigate = useNavigate();
  const { api, ready } = useHomeworkApi();
  const [loaded, setLoaded] = useState<{ homework: Homework; asks: Ask[] } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setError("");
    const load = async () => {
      let homework: Homework;
      let before: number;
      do {
        before = answeredCount(id);
        homework = await api.get(id);
      } while (answeredCount(id) !== before); // a reply arrived meanwhile; this copy may lack it
      return { homework, asks: openAsks(id) };
    };
    load().then(
      (result) => !cancelled && setLoaded(result),
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [api, id, ready, attempt]);

  if (loaded) return <Workspace initial={loaded.homework} initialAsks={loaded.asks} api={api} />;
  return (
    <div className="hw-message">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <div className="hw-row">
            <button type="button" className="hw-btn" onClick={() => setAttempt((n) => n + 1)}>{s.retry}</button>
            <button type="button" className="hw-btn" onClick={() => navigate("/homework")}>{s.back}</button>
          </div>
        </>
      ) : (
        <p>{s.loading}</p>
      )}
    </div>
  );
}

function HomeworkHome() {
  const { locale } = useLocale();
  const s = homeworkStrings(locale);
  const navigate = useNavigate();
  const { api, ready } = useHomeworkApi();
  const { items, error: listError, reorder } = useHomeworkList();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState("");
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const upload = useCallback(
    async (file: File | undefined) => {
      if (!file || uploading) return;
      if (!/\.(pdf|png|jpe?g)$/i.test(file.name)) return setError(s.wrongType);
      if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return setError(s.tooLarge);
      setError("");
      setUploading(file.name);
      try {
        const created = await api.upload(file);
        notifyHomeworkChanged();
        // Splitting is slow; don't pull the student back here if they have moved on.
        if (mounted.current) navigate(`/homework/${created.id}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setUploading("");
      }
    },
    [api, navigate, s, uploading],
  );

  const { shown, listProps, itemProps } = useDragOrder(items ?? [], (ids) => {
    setError("");
    reorder(ids).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  });

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void upload(e.dataTransfer.files[0]);
  };

  return (
    <div className="hw-home">
      <header>
        <h1 className="hw-home-title">{s.title}</h1>
        <p className="hw-home-sub">{s.subtitle}</p>
      </header>

      <div
        className={`hw-drop${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return; // a homework card passing over
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        aria-busy={Boolean(uploading)}
      >
        {uploading ? (
          <div role="status">
            <span className="hw-spinner" aria-hidden />
            <p className="hw-drop-title">{s.splitting}</p>
            <p className="hw-drop-hint">{uploading}</p>
            <p className="hw-drop-hint">{s.splittingHint}</p>
          </div>
        ) : (
          <>
            <p className="hw-drop-title">{s.dropTitle}</p>
            <p className="hw-drop-hint">{s.dropHint}</p>
            <button
              type="button"
              className="hw-btn hw-btn--primary"
              disabled={!ready}
              onClick={() => inputRef.current?.click()}
            >
              {s.choose}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              hidden
              aria-label={s.dropTitle}
              onChange={(e) => {
                void upload(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </>
        )}
      </div>
      {error ? <p className="hw-error" role="alert">{error}</p> : null}

      <section {...listProps}>
        <h2 className="hw-home-h2">{s.yours}</h2>
        {listError ? (
          <p className="hw-error" role="alert">{listError}</p>
        ) : items === null ? (
          <p className="hw-muted">{s.loading}</p>
        ) : items.length === 0 ? (
          <p className="hw-muted">{s.none}</p>
        ) : (
          <ul className="hw-cards">
            {shown.map((h) => (
              <li key={h.id} {...itemProps(h.id)}>
                <Link
                  className="hw-card"
                  to={`/homework/${h.id}`}
                  draggable={false}
                  title={shown.length > 1 ? s.dragHint : undefined}
                >
                  <span className="hw-card-title">{h.title}</span>
                  <span className="hw-card-meta">
                    {s.solvedOf(h.done, h.total)} · {new Date(h.updated_at).toLocaleDateString(locale)}
                  </span>
                  <progress className="hw-progress" value={h.done} max={h.total} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
