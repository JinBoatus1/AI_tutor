import { useCallback, useEffect, useRef, useState } from "react";

function readStoredPct(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? parseFloat(raw) : NaN;
    if (!Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, v));
  } catch {
    return fallback;
  }
}

type UseVerticalSplitPctOptions = {
  storageKey: string;
  defaultPct: number;
  minPct: number;
  maxPct: number;
};

/**
 * Drag a horizontal splitter to set top pane height as % of container. Start it from onMouseDown,
 * or from onPointerDown (with `touch-action: none` on the splitter) to support touch as well.
 */
export function useVerticalSplitPct({
  storageKey,
  defaultPct,
  minPct,
  maxPct,
}: UseVerticalSplitPctOptions) {
  const [pct, setPct] = useState(() => readStoredPct(storageKey, defaultPct, minPct, maxPct));
  const pctRef = useRef(pct);
  pctRef.current = pct;
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startPct: number } | null>(null);

  const persist = useCallback(
    (value: number) => {
      try {
        localStorage.setItem(storageKey, String(value));
      } catch {
        /* ignore */
      }
    },
    [storageKey]
  );

  const handleMove = useCallback(
    (e: PointerEvent) => {
      const start = dragRef.current;
      const el = containerRef.current;
      if (!start || !el) return;
      const rect = el.getBoundingClientRect();
      if (rect.height < 40) return;
      const dy = e.clientY - start.startY;
      const next = Math.min(maxPct, Math.max(minPct, start.startPct + (dy / rect.height) * 100));
      setPct(next);
    },
    [minPct, maxPct]
  );

  const handleEnd = useCallback(() => {
    dragRef.current = null;
    window.removeEventListener("pointermove", handleMove);
    window.removeEventListener("pointerup", handleEnd);
    window.removeEventListener("pointercancel", handleEnd);
    persist(pctRef.current);
  }, [handleMove, persist]);

  const onResizeStart = useCallback(
    (e: { clientY: number; preventDefault: () => void }) => {
      e.preventDefault();
      dragRef.current = { startY: e.clientY, startPct: pct };
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleEnd);
      window.addEventListener("pointercancel", handleEnd);
    },
    [pct, handleMove, handleEnd]
  );

  useEffect(() => {
    return () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [handleMove, handleEnd]);

  return { pct, setPct, containerRef, onResizeStart };
}
