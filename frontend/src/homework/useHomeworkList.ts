import { useCallback, useEffect, useState } from "react";
import { HOMEWORK_CHANGED_EVENT, notifyHomeworkChanged, useHomeworkApi, type HomeworkSummary } from "./api";

/** The student's homework, newest first. `items` is null until the first load finishes. */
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

  return { items, error, remove };
}
