import { useCallback, useEffect, useMemo, useState } from "react";
import { apiUrl } from "../apiBase";
import { useAuth } from "../context/AuthContext";

export type LectureState = "open" | "closed" | "scheduled";
export type LectureRelease = { id: string; title: string; state: LectureState; opens_at: string | null; open: boolean };
export type CourseRelease = { book_id: string; can_manage: boolean; lectures: LectureRelease[] };

const CHANGED_EVENT = "course-release-changed";

async function request(bookId: string, token: string | null, init?: RequestInit): Promise<CourseRelease> {
  const resp = await fetch(apiUrl(`/api/courses/${encodeURIComponent(bookId)}/release`), {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await resp.json().catch(() => null);
  if (!resp.ok) throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${resp.status}`);
  if (!Array.isArray(body?.lectures)) throw new Error("Unexpected response");
  return body as CourseRelease;
}

export async function saveCourseRelease(
  bookId: string,
  token: string | null,
  lectures: Pick<LectureRelease, "id" | "state" | "opens_at">[],
): Promise<CourseRelease> {
  const saved = await request(bookId, token, {
    method: "PUT",
    body: JSON.stringify({
      lectures: Object.fromEntries(lectures.map((l) => [l.id, { state: l.state, opens_at: l.opens_at }])),
    }),
  });
  window.dispatchEvent(new Event(CHANGED_EVENT));
  return saved;
}

/** "8.1 Title" or "8 Title" -> "8" */
export function lectureIdOf(title: string | null | undefined): string {
  return (title ?? "").trim().split(/[\s.]/, 1)[0];
}

/**
 * Which lectures of a course are open. Uploaded books have no release settings. If the server
 * cannot be asked, nothing is shown as locked: the server refuses closed lectures anyway.
 */
export function useCourseRelease(bookId: string) {
  const { token } = useAuth();
  const [release, setRelease] = useState<CourseRelease | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (bookId.startsWith("user_")) return;
    try {
      const next = await request(bookId, token);
      setRelease(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bookId, token]);

  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(CHANGED_EVENT, onChange);
    window.addEventListener("focus", onChange); // a lecture may have opened since
    return () => {
      window.removeEventListener(CHANGED_EVENT, onChange);
      window.removeEventListener("focus", onChange);
    };
  }, [reload]);

  const current = release?.book_id === bookId ? release : null;
  const canManage = current?.can_manage ?? false;
  /** Closed lectures by id. Instructors can open them all, but still see which ones students cannot. */
  const closed = useMemo(
    () => new Map((current?.lectures ?? []).filter((l) => !l.open).map((l) => [l.id, l] as const)),
    [current],
  );
  const lockedFor = useCallback(
    (title: string | null | undefined) => (canManage ? null : closed.get(lectureIdOf(title)) ?? null),
    [canManage, closed],
  );
  return { release: current, failed, canManage, closed, lockedFor };
}
