/** Only one voice at a time: a call, the greeting or a sample stops whatever was sounding before it. */
let current: (() => void) | null = null;

/** Take over; `stop` is called when something else does. Returns the function that gives the stage back. */
export function takeStage(stop: () => void): () => void {
  const before = current;
  current = stop;
  before?.();
  return () => {
    if (current === stop) current = null;
  };
}

export const stageBusy = () => current !== null;

export const silence = () => current?.();

/** Keys that only move the focus or modify another key are not an action. */
const PASSIVE_KEYS = ["Tab", "Shift", "Control", "Alt", "Meta"];

/** Runs `fn` on every click, tap or key press, before the page handles it. Returns the function that stops it. */
export function onUserAction(fn: (e: Event) => void): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!PASSIVE_KEYS.includes(e.key)) fn(e);
  };
  document.addEventListener("pointerdown", fn, true);
  document.addEventListener("keydown", onKey, true);
  return () => {
    document.removeEventListener("pointerdown", fn, true);
    document.removeEventListener("keydown", onKey, true);
  };
}
