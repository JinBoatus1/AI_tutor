import { useMemo } from "react";
import { apiUrl } from "../apiBase";
import { useAuth } from "../context/AuthContext";
import { getOrCreateStudentId } from "../utils/studentId";

export type ProblemStatus = "todo" | "in_progress" | "done";
export type Message = { role: "student" | "tutor"; text: string; at: string };
export type Thread = { id: string; quote: string; messages: Message[] };

export type Problem = {
  id: string;
  label: string;
  statement: string;
  pages: number[];
  has_figure: boolean;
  status: ProblemStatus;
  approach: string;
  threads: Thread[];
};

export type Homework = {
  id: string;
  title: string;
  filename: string;
  page_count: number;
  active_problem: string;
  problems: Problem[];
};

export type HomeworkSummary = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  total: number;
  done: number;
};

export type AskBody = { message: string; thread_id: string; quote: string; locale: string };

export const MAIN_THREAD = "main";
export const MAX_UPLOAD_MB = 20;

/** Fired after anything the homework lists show has changed (title, progress, added, deleted). */
export const HOMEWORK_CHANGED_EVENT = "homework-changed";
export function notifyHomeworkChanged(): void {
  window.dispatchEvent(new Event(HOMEWORK_CHANGED_EVENT));
}

async function errorText(resp: Response): Promise<string> {
  try {
    const body = await resp.json();
    if (typeof body?.detail === "string") return body.detail;
  } catch {
    /* not JSON */
  }
  return `HTTP ${resp.status}`;
}

/** Browsers refuse keepalive requests with bodies over 64 KB. */
const KEEPALIVE_MAX_BYTES = 60_000;

export function createHomeworkApi(getToken: () => Promise<string | null>) {
  let lastToken: string | null = null;
  /** `exiting`: the page is closing, so the request must start without waiting for a token. */
  const request = async (path: string, init: RequestInit = {}, exiting = false): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("X-Student-Id", getOrCreateStudentId());
    if (!exiting) lastToken = await getToken();
    if (lastToken) headers.set("Authorization", `Bearer ${lastToken}`);
    const resp = await fetch(apiUrl(`/api/homework${path}`), { ...init, headers });
    if (!resp.ok) throw new Error(await errorText(resp));
    return resp;
  };
  const json = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return (await request(path, init)).json() as Promise<T>;
  };

  return {
    list: () => json<HomeworkSummary[]>("GET", ""),
    /** Keeps the order of the student's homework; every id, first one first. */
    reorder: (ids: string[]) => json<unknown>("PUT", "/order", { ids }),
    get: (hid: string) => json<Homework>("GET", `/${hid}`),
    async upload(file: File): Promise<Homework> {
      const form = new FormData();
      form.append("file", file);
      return (await request("", { method: "POST", body: form })).json();
    },
    update: (hid: string, body: { title?: string; active_problem?: string }) =>
      json<HomeworkSummary>("PATCH", `/${hid}`, body),
    remove: (hid: string) => json<unknown>("DELETE", `/${hid}`),
    /** A page needs the same headers as everything else, so it is fetched, not linked. */
    page: async (hid: string, page: number) => (await request(`/${hid}/pages/${page}`)).blob(),
    addProblem: (hid: string, body: { label: string; statement: string }) =>
      json<Problem>("POST", `/${hid}/problems`, body),
    updateProblem: (
      hid: string,
      pid: string,
      body: Partial<Pick<Problem, "label" | "statement" | "approach" | "status">>,
    ) => json<Omit<Problem, "threads">>("PATCH", `/${hid}/problems/${pid}`, body),
    /** Keepalive lets the save finish even if the tab is closed meanwhile. */
    async saveApproach(hid: string, pid: string, approach: string, exiting: boolean): Promise<void> {
      const body = JSON.stringify({ approach });
      const keepalive = new Blob([body]).size <= KEEPALIVE_MAX_BYTES;
      const headers = { "Content-Type": "application/json" };
      await request(`/${hid}/problems/${pid}`, { method: "PATCH", headers, body, keepalive }, exiting);
    },
    removeProblem: (hid: string, pid: string) => json<unknown>("DELETE", `/${hid}/problems/${pid}`),
    ask: (hid: string, pid: string, body: AskBody) =>
      json<{ messages: Message[]; status: ProblemStatus }>("POST", `/${hid}/problems/${pid}/ask`, body),
    /** Sets a voice call about this problem up; the body carries the WebRTC offer. */
    voiceCall: (hid: string, pid: string, body: unknown) =>
      request(`/${hid}/problems/${pid}/voice_call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    /** Keeps what was said in a call in the problem's main conversation. */
    async saveSpoken(hid: string, pid: string, messages: Omit<Message, "at">[], exiting: boolean): Promise<void> {
      const body = JSON.stringify({ messages });
      const keepalive = new Blob([body]).size <= KEEPALIVE_MAX_BYTES;
      const headers = { "Content-Type": "application/json" };
      await request(`/${hid}/problems/${pid}/spoken`, { method: "POST", headers, body, keepalive }, exiting);
    },
    removeThread: (hid: string, pid: string, tid: string) =>
      json<unknown>("DELETE", `/${hid}/problems/${pid}/threads/${tid}`),
  };
}

export type HomeworkApi = ReturnType<typeof createHomeworkApi>;

/** `ready` is false until sign-in state is known; `userKey` changes when the account does. */
export function useHomeworkApi(): { api: HomeworkApi; ready: boolean; userKey: string } {
  const { getFreshToken, loading, user } = useAuth();
  const api = useMemo(() => createHomeworkApi(getFreshToken), [getFreshToken]);
  return { api, ready: !loading, userKey: user?.uid ?? "" };
}
