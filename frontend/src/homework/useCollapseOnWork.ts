import { useEffect, useRef } from "react";

/**
 * Calls `collapse` once the student works in the page: a click or any typing outside the sidebar.
 * Clicks count when they finish, so nothing moves under the pointer on its way.
 */
export function useCollapseOnWork(enabled: boolean, collapse: () => void): void {
  const latest = useRef(collapse);
  useEffect(() => {
    latest.current = collapse;
  });
  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    // After the event's own handlers, which may still need the click's position.
    const collapseSoon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current());
    };
    // The page itself; dialogs opened from the sidebar sit beside it.
    const inPage = (e: Event) => e.target instanceof Element && e.target.closest(".content") !== null;
    const onClick = (e: Event) => {
      // Selecting text ends in a click too. "Ask about this" is placed by the selection, so stay put.
      if (inPage(e) && (window.getSelection()?.isCollapsed ?? true)) collapseSoon();
    };
    const onInput = (e: Event) => {
      if (inPage(e)) collapseSoon();
    };
    // On the way down: a handler may remove the button it was on before the click gets back up here.
    document.addEventListener("input", onInput, true);
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [enabled]);
}
