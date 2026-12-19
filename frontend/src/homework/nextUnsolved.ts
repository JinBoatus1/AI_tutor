import type { ProblemStatus } from "./api";

/** The first unsolved problem after `index`, wrapping around; -1 when no other is left. */
export function nextUnsolved(problems: { status: ProblemStatus }[], index: number): number {
  for (let step = 1; step < problems.length; step++) {
    const i = (index + step) % problems.length;
    if (problems[i].status !== "done") return i;
  }
  return -1;
}
