import { useCallback, useEffect, useRef, useState } from "react";
import { HOMEWORK_CHANGED_EVENT, notifyHomeworkChanged, useHomeworkApi, type HomeworkSummary } from "./api";
import { inOrder } from "./useDragOrder";

/** The student's homework in their own order, new ones first. `items` is null until the first load finishes. */
export function useHomeworkList() {
  const { api, ready, userKey } = useHomeworkApi();
  const [items, setItems] = useState<HomeworkSummary[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ready) return;
    let latest = 0;
    const load = async () => {
      const mine = ++latest;
      try {
        const list = await api.list();
        if (mine !== latest) return;
        setItems(list);
        setError("");
      } catch (e) {
        if (mine === latest) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    window.addEventListener(HOMEWORK_CHANGED_EVENT, load);
    return () => {
      latest = -1;
      window.removeEventListener(HOMEWORK_CHANGED_EVENT, load);
    };
  }, [api, ready, userKey]);

  const remove = useCallback(
    async (id: string) => {
      await api.remove(id);
      notifyHomeworkChanged();
    },
    [api],
  );

  const saving = useRef<{ last: Promise<unknown>; count: number }>({ last: Promise.resolve(), count: 0 });
  /** Shows the new order at once, then saves it. Quick moves are saved one after another. */
  const reorder = useCallback(
    async (ids: string[]) => {
      setItems((now) => now && inOrder(now, ids));
      const mine = ++saving.current.count;
      const save = saving.current.last.then(() => api.reorder(ids));
      saving.current.last = save.catch(() => undefined);
      try {
        await save;
      } finally {
        // Tells the other list, and after a failure puts this one back.
        if (mine === saving.current.count) notifyHomeworkChanged();
      }
    },
    [api],
  );

  return { items, error, remove, reorder };
}
