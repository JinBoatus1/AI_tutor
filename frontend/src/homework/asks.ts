import type { Message, ProblemStatus } from "./api";

export type AskResult = { messages: Message[]; status: ProblemStatus };
export type Ask = {
  hid: string;
  pid: string;
  tid: string;
  quote: string;
  message: string;
  result: Promise<AskResult>;
};

/**
 * Questions whose reply no workspace has shown yet. They live outside React so that a student
 * who leaves a homework mid-question finds it still pending on return, or gets it back if it failed.
 */
const open = new Map<string, Ask>();
const answered = new Map<string, number>();
const keyOf = (a: Pick<Ask, "hid" | "pid" | "tid">) => `${a.hid}:${a.pid}:${a.tid}`;

export function startAsk(ask: Omit<Ask, "result">, run: () => Promise<AskResult>): Ask {
  const entry: Ask = { ...ask, result: run() };
  open.set(keyOf(entry), entry);
  entry.result.then(
    () => {
      forgetAsk(entry);
      answered.set(entry.hid, answeredCount(entry.hid) + 1);
    },
    () => {
      /* kept until a workspace has given the question back */
    },
  );
  return entry;
}

export function forgetAsk(ask: Ask): void {
  if (open.get(keyOf(ask)) === ask) open.delete(keyOf(ask));
}

export const openAsks = (hid: string): Ask[] => [...open.values()].filter((a) => a.hid === hid);

/** Grows with each reply; a homework loaded while it grew may be missing that reply. */
export const answeredCount = (hid: string): number => answered.get(hid) ?? 0;
