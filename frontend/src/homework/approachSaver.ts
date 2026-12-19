export type SaveState = "saved" | "saving" | "error";

/**
 * Autosaves each problem's approach notes. Saves of one problem never overlap, so a slow
 * earlier request cannot land after a newer one; text typed meanwhile goes out next.
 * The reported state covers all problems: it is "error" while any of them is unsaved.
 */
export function createApproachSaver(
  save: (pid: string, text: string, exiting: boolean) => Promise<unknown>,
  onState: (state: SaveState) => void,
  delayMs = 800,
) {
  const unsaved = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Map<string, Promise<boolean>>();
  const failed = new Set<string>();

  const report = () =>
    onState(running.size || timers.size ? "saving" : failed.size ? "error" : "saved");

  const stopTimer = (pid: string) => {
    clearTimeout(timers.get(pid));
    timers.delete(pid);
  };

  /** Keep the text for the next attempt, unless the student has typed something newer. */
  const keep = (pid: string, text: string) => {
    if (!unsaved.has(pid)) unsaved.set(pid, text);
    failed.add(pid);
  };

  const run = async (pid: string): Promise<boolean> => {
    while (unsaved.has(pid)) {
      const text = unsaved.get(pid)!;
      unsaved.delete(pid);
      try {
        await save(pid, text, false);
        failed.delete(pid);
      } catch {
        keep(pid, text);
        return false;
      }
    }
    return true;
  };

  /** Saves now; resolves to false if it failed (the text is kept for the next try). */
  const flush = (pid: string): Promise<boolean> => {
    stopTimer(pid);
    const current = running.get(pid);
    if (current) return current;
    if (!unsaved.has(pid)) return Promise.resolve(true);
    const promise = run(pid).then((ok) => {
      running.delete(pid);
      report();
      return ok;
    });
    running.set(pid, promise);
    report();
    return promise;
  };

  return {
    queue(pid: string, text: string) {
      unsaved.set(pid, text);
      stopTimer(pid);
      timers.set(pid, setTimeout(() => void flush(pid), delayMs));
      report();
    },
    flush,
    flushAll: () => Promise.all([...unsaved.keys()].map(flush)),
    /** The page is closing: send everything at once, as nothing can wait for a reply. */
    flushOnExit() {
      for (const [pid, text] of [...unsaved]) {
        stopTimer(pid);
        unsaved.delete(pid);
        save(pid, text, true).then(
          () => failed.delete(pid),
          () => keep(pid, text),
        ).finally(report);
      }
    },
    /** Forget a deleted problem. */
    drop(pid: string) {
      stopTimer(pid);
      unsaved.delete(pid);
      failed.delete(pid);
      report();
    },
  };
}
