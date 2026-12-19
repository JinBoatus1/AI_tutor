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
