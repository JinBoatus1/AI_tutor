import { apiUrl } from "../apiBase";
import { clipFilename } from "./voice";

export type TutorStatus = "not_started" | "working" | "stuck" | "mistake" | "solved";
export type Trigger = "voice" | "idle" | "manual" | "start";

export type TurnRequest = {
  problem: string;
  frame_b64: string | null;
  trigger: Trigger;
  utterance?: string;
  history: { role: "student" | "tutor"; text: string }[];
  hint_level: number;
  idle_seconds?: number;
  locale: string;
};

export type TurnResponse = {
  respond: boolean;
  reply: string;
  status: TutorStatus;
  hint_level: number;
  observation: string;
};

async function errorText(resp: Response): Promise<string> {
  try {
    const body = await resp.json();
    if (typeof body?.detail === "string") return body.detail;
  } catch {
    /* not JSON */
  }
  return `HTTP ${resp.status}`;
}

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const resp = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) throw new Error(await errorText(resp));
  return (await resp.json()) as T;
}

export function tutorTurn(req: TurnRequest, signal?: AbortSignal): Promise<TurnResponse> {
  return postJson<TurnResponse>("/api/live_tutor/turn", req, signal);
}

export async function readProblem(frame_b64: string, locale: string): Promise<string> {
  const r = await postJson<{ problem: string }>("/api/live_tutor/read_problem", { frame_b64, locale });
  return r.problem;
}

export async function transcribe(clip: Blob, locale: string): Promise<string> {
  const form = new FormData();
  form.append("audio", clip, clipFilename(clip));
  form.append("locale", locale);
  const resp = await fetch(apiUrl("/api/live_tutor/transcribe"), { method: "POST", body: form });
  if (!resp.ok) throw new Error(await errorText(resp));
  const body = (await resp.json()) as { text: string };
  return body.text ?? "";
}
