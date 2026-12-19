import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import type { OutlineSectionPreviewDetail } from "../LearningBarPanel";
import { sameSection, type CurrentSection } from "../utils/currentSection";

/**
 * Bridges the global Sidebar (which shows conversation History) with Learning Mode,
 * which owns the chat session state + load logic. LearningModel publishes its active
 * session / refresh counter and registers its handlers; the sidebar reads those and
 * requests select/new. When Learning Mode isn't mounted, requests are stashed as
 * "pending" and applied once it mounts (the sidebar navigates there).
 */
/** Pick a course up again: its last section, and the voice call when the student asked for it aloud. */
export type ResumeRequest = {
  bookId: string;
  section: CurrentSection | null;
  /** What they said they want ("" = just continue); null when they clicked instead of talking. */
  request: string | null;
};
type Handlers = {
  select: (sid: string) => void;
  newChat: () => void;
  previewSection: (d: OutlineSectionPreviewDetail) => void;
  resume: (r: ResumeRequest) => void;
};
type Pending =
  | { kind: "select"; sid: string }
  | { kind: "new" }
  | { kind: "preview"; detail: OutlineSectionPreviewDetail }
  | { kind: "resume"; resume: ResumeRequest }
  | null;

interface Bridge {
  activeSessionId: string | null;
  refreshTrigger: number;
  publishActive: (id: string | null) => void;
  publishRefresh: (n: number) => void;
  attach: (h: Handlers) => () => void;
  select: (sid: string) => void;
  newChat: () => void;
  previewSection: (d: OutlineSectionPreviewDetail) => void;
  resume: (r: ResumeRequest) => void;
  takePending: () => Pending;
  /** The section the textbook panel shows, for the sidebar's ribbon (spec D10). */
  currentSection: CurrentSection | null;
  publishSection: (s: CurrentSection | null) => void;
}

const Ctx = createContext<Bridge | null>(null);

export function SessionBridgeProvider({ children }: { children: ReactNode }) {
  const [activeSessionId, setActive] = useState<string | null>(null);
  const [refreshTrigger, setRefresh] = useState(0);
  const handlersRef = useRef<Handlers | null>(null);
  const pendingRef = useRef<Pending>(null);
  const [currentSection, setCurrentSection] = useState<CurrentSection | null>(null);
  // An equal value keeps the old object, so consumers don't re-render (the value object is rebuilt each render).
  const publishSection = useCallback((s: CurrentSection | null) => {
    setCurrentSection((prev) => (sameSection(prev, s) ? prev : s));
  }, []);

  const publishActive = useCallback((id: string | null) => setActive(id), []);
  const publishRefresh = useCallback((n: number) => setRefresh(n), []);

  const attach = useCallback((h: Handlers) => {
    handlersRef.current = h;
    return () => {
      if (handlersRef.current === h) handlersRef.current = null;
    };
  }, []);

  const select = useCallback((sid: string) => {
    if (handlersRef.current) handlersRef.current.select(sid);
    else pendingRef.current = { kind: "select", sid };
  }, []);

  const newChat = useCallback(() => {
    if (handlersRef.current) handlersRef.current.newChat();
    else pendingRef.current = { kind: "new" };
  }, []);

  const previewSection = useCallback((d: OutlineSectionPreviewDetail) => {
    if (handlersRef.current) handlersRef.current.previewSection(d);
    else pendingRef.current = { kind: "preview", detail: d };
  }, []);

  const resume = useCallback((r: ResumeRequest) => {
    if (handlersRef.current) handlersRef.current.resume(r);
    else pendingRef.current = { kind: "resume", resume: r };
  }, []);

  const takePending = useCallback(() => {
    const p = pendingRef.current;
    pendingRef.current = null;
    return p;
  }, []);

  return (
    <Ctx.Provider
      value={{ activeSessionId, refreshTrigger, publishActive, publishRefresh, attach, select, newChat, previewSection, resume, takePending, currentSection, publishSection }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useSessionBridge() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSessionBridge must be used within SessionBridgeProvider");
  return c;
}
