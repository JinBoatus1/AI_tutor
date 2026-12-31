import { Fragment, useState, useEffect, useRef, useCallback, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useLocale } from "../i18n/LocaleContext";
import { useFeedback } from "../feedback/FeedbackContext";
import SidebarHistory from "./SidebarHistory";
import VoiceToggle from "../voice/VoiceToggle";
import SidebarHomework from "../homework/SidebarHomework";
import { useCollapseOnWork } from "../homework/useCollapseOnWork";
import LearningBarPanel, { type OutlineSectionPreviewDetail } from "../LearningBarPanel";
import { useSessionBridge } from "../context/SessionBridge";
import { useOnboarding } from "../context/OnboardingContext";
import { getOrCreateStudentId } from "../utils/studentId";
import { ONBOARDING_PREPARE_EVENT, ONBOARDING_STEP_EVENT } from "../onboarding/onboardingStorage";
import "./Sidebar.css";

/* ---- inline icons (no icon dependency) ---- */
const I = {
  menu: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
      <line x1="4" y1="7" x2="20" y2="7" /><line x1="4" y1="12" x2="16" y2="12" /><line x1="4" y1="17" x2="20" y2="17" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" />
    </svg>
  ),
  learning: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 5.5A2 2 0 0 1 5 4h5v15H5a2 2 0 0 0-2 1.2z" /><path d="M21 5.5A2 2 0 0 0 19 4h-5v15h5a2 2 0 0 1 2 1.2z" />
    </svg>
  ),
  grader: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5" /><path d="m9.5 14 1.8 1.8L15 12" />
    </svg>
  ),
  homework: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z" />
    </svg>
  ),
  live: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" />
    </svg>
  ),
  course: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7l9-4 9 4-9 4-9-4z" /><path d="M21 10v4.5" /><path d="M7 12v3.6c0 1.1 2.2 2.4 5 2.4s5-1.3 5-2.4V12" />
    </svg>
  ),
  profile: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="4" /><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
    </svg>
  ),
  progress: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 6 2 2 3-3" /><path d="m3 13 2 2 3-3" /><path d="M11 6h10" /><path d="M11 13h10" /><path d="M3 19h18" />
    </svg>
  ),
  history: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 4v4h4" /><path d="M12 8v4l3 2" />
    </svg>
  ),
  feedback: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  ),
  chevron: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 6 6 6-6 6" />
    </svg>
  ),
  tour: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4l2.5 2.5" />
    </svg>
  ),
};

type Tab = { key: string; labelKey: "sidebar.learningMode" | "sidebar.homework" | "sidebar.liveTutor" | "sidebar.grades" | "sidebar.autoGrader"; icon: ReactNode; path: string };

const TABS: Tab[] = [
  { key: "/learning", labelKey: "sidebar.learningMode", icon: I.learning, path: "/learning" },
  { key: "/homework", labelKey: "sidebar.homework", icon: I.homework, path: "/homework" },
  { key: "/live-tutor", labelKey: "sidebar.liveTutor", icon: I.live, path: "/live-tutor" },
  { key: "/grades", labelKey: "sidebar.grades", icon: I.course, path: "/grades" },
  // Auto Grader is hidden for now: restore this line and its card in Home.tsx. The /autograder route still works.
  // { key: "/autograder", labelKey: "sidebar.autoGrader", icon: I.grader, path: "/autograder" },
];

const SIDEBAR_PROGRESS_OPEN_KEY = "sidebar-open-progress";
const SIDEBAR_HISTORY_OPEN_KEY = "sidebar-open-history";
/** Hidden until chats are saved on the server again; then also restore the tour's "history" step. */
const SHOW_HISTORY: boolean = false;
const SIDEBAR_PROGRESS_H_KEY = "sidebar-progress-height";
const PROGRESS_MIN_H = 160;
const HISTORY_MIN_RESERVE = 56;

function readSidebarSectionOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeSidebarSectionOpen(key: string, open: boolean): void {
  try {
    localStorage.setItem(key, open ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function readSidebarProgressHeight(): number | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_PROGRESS_H_KEY);
    const v = raw ? parseInt(raw, 10) : NaN;
    if (!Number.isFinite(v)) return null;
    return Math.max(PROGRESS_MIN_H, v);
  } catch {
    return null;
  }
}

function writeSidebarProgressHeight(height: number | null): void {
  try {
    if (height == null) localStorage.removeItem(SIDEBAR_PROGRESS_H_KEY);
    else localStorage.setItem(SIDEBAR_PROGRESS_H_KEY, String(Math.round(height)));
  } catch {
    /* ignore */
  }
}

export default function Sidebar() {
  const { user, loading, logout, setShowSignIn } = useAuth();
  const { t } = useLocale();
  const { openFeedback } = useFeedback();
  const navigate = useNavigate();
  const location = useLocation();
  const bridge = useSessionBridge();
  const { startOnboarding, active: tourActive } = useOnboarding();
  const [studentId] = useState(() => getOrCreateStudentId());
  const onLearning = location.pathname.startsWith("/learning");
  const [collapsed, setCollapsed] = useState<boolean>(() => localStorage.getItem("sidebar-collapsed") === "1");
  // Working on a homework makes room for it. Not persisted: "sidebar-collapsed" keeps the student's own choice.
  useCollapseOnWork(location.pathname.startsWith("/homework") && !tourActive, () => setCollapsed(true));

  const previewSection = (detail: OutlineSectionPreviewDetail) => {
    bridge.previewSection(detail);
    if (!onLearning) navigate("/learning");
    // Opening a section makes room for its pages. Not persisted: "sidebar-collapsed" keeps the
    // reader's own choice for the next visit. The tour points at sidebar parts, so it stays open then.
    if (!tourActive) setCollapsed(true);
  };

  const [openProgress, setOpenProgress] = useState(() => readSidebarSectionOpen(SIDEBAR_PROGRESS_OPEN_KEY));
  const [openHistory, setOpenHistory] = useState(() => SHOW_HISTORY && readSidebarSectionOpen(SIDEBAR_HISTORY_OPEN_KEY));
  const [progressHeight, setProgressHeight] = useState<number | null>(() => readSidebarProgressHeight());
  const shellRef = useRef<HTMLDivElement>(null);
  const progressEmbedRef = useRef<HTMLDivElement>(null);
  const historyHeadRef = useRef<HTMLButtonElement>(null);
  const openHistoryRef = useRef(openHistory);
  openHistoryRef.current = openHistory;
  const dragRef = useRef<{ pointerId: number; startY: number; startH: number } | null>(null);

  const clampProgressHeight = useCallback((desired: number) => {
    const shell = shellRef.current;
    const embed = progressEmbedRef.current;
    if (!shell || !embed) return Math.max(PROGRESS_MIN_H, desired);
    const shellBottom = shell.getBoundingClientRect().bottom;
    const embedTop = embed.getBoundingClientRect().top;
    const histHead = historyHeadRef.current?.getBoundingClientRect().height ?? 0;
    const histReserve = openHistoryRef.current ? histHead + HISTORY_MIN_RESERVE : 8;
    const max = Math.max(PROGRESS_MIN_H, shellBottom - embedTop - histReserve);
    return Math.round(Math.min(max, Math.max(PROGRESS_MIN_H, desired)));
  }, []);

  const onProgressResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const embed = progressEmbedRef.current;
    if (!embed) return;
    e.preventDefault();
    const startH = embed.getBoundingClientRect().height;
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startH };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onProgressResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const next = clampProgressHeight(drag.startH + (e.clientY - drag.startY));
    setProgressHeight(next);
  };

  const endProgressResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    setProgressHeight((h) => {
      if (h == null) return h;
      const clamped = clampProgressHeight(h);
      writeSidebarProgressHeight(clamped);
      return clamped;
    });
  };

  const resetProgressHeight = () => {
    dragRef.current = null;
    setProgressHeight(null);
    writeSidebarProgressHeight(null);
  };

  useEffect(() => {
    if (collapsed || !openProgress) return;
    const reclamp = () => {
      setProgressHeight((h) => {
        if (h == null) return h;
        const next = clampProgressHeight(h);
        if (next !== h) writeSidebarProgressHeight(next);
        return next;
      });
    };
    reclamp();
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, [clampProgressHeight, openHistory, collapsed, openProgress]);

  const toggleProgress = () => {
    setOpenProgress((o) => {
      const next = collapsed || !o; // from the rail, where it is out of sight, the icon always shows it
      writeSidebarSectionOpen(SIDEBAR_PROGRESS_OPEN_KEY, next);
      return next;
    });
  };

  const toggleHistory = () => {
    setOpenHistory((o) => {
      const next = !o;
      writeSidebarSectionOpen(SIDEBAR_HISTORY_OPEN_KEY, next);
      return next;
    });
  };

  const saveCollapsed = (next: boolean) => {
    localStorage.setItem("sidebar-collapsed", next ? "1" : "0");
    setCollapsed(next);
  };

  useEffect(() => {
    const onPrepare = () => {
      setCollapsed(false);
      localStorage.setItem("sidebar-collapsed", "0");
      setOpenProgress(true);
      writeSidebarSectionOpen(SIDEBAR_PROGRESS_OPEN_KEY, true);
    };
    const onStep = (e: Event) => {
      const stepId = (e as CustomEvent<{ stepId?: string }>).detail?.stepId;
      if (stepId === "history") {
        setOpenHistory(true);
        writeSidebarSectionOpen(SIDEBAR_HISTORY_OPEN_KEY, true);
      }
    };
    window.addEventListener(ONBOARDING_PREPARE_EVENT, onPrepare);
    window.addEventListener(ONBOARDING_STEP_EVENT, onStep);
    return () => {
      window.removeEventListener(ONBOARDING_PREPARE_EVENT, onPrepare);
      window.removeEventListener(ONBOARDING_STEP_EVENT, onStep);
    };
  }, []);

  const activeKey = location.pathname.startsWith("/autograder")
    ? "/autograder"
    : location.pathname.startsWith("/homework")
      ? "/homework"
    : location.pathname.startsWith("/live-tutor")
      ? "/live-tutor"
    : location.pathname.startsWith("/grades")
      ? "/grades"
      : location.pathname.startsWith("/learning")
        ? "/learning"
        : location.pathname.startsWith("/profile")
          ? "/profile"
          : "/";

  const go = (tab: Tab) => {
    navigate(tab.path);
  };

  const goProfile = () => {
    if (!user && !loading) {
      setShowSignIn(true);
      return;
    }
    navigate("/profile");
  };

  const onRestartTour = () => {
    if (!onLearning) navigate("/learning");
    window.setTimeout(() => startOnboarding({ force: true }), onLearning ? 120 : 320);
  };

  return (
    <aside
      className={`sb${collapsed ? " sb--collapsed" : ""}`}
      aria-label="Main navigation"
      // Anywhere on the narrow rail opens it; an icon does its own job as well.
      onClick={collapsed ? () => saveCollapsed(false) : undefined}
    >
      {collapsed ? (
        <button
          type="button"
          className="sb-expand"
          title={t("sidebar.expand")}
          aria-label={t("sidebar.expand")}
          aria-expanded={false}
        >
          {I.chevron}
        </button>
      ) : null}
      <div className="sb-top">
        {collapsed ? null : (
          <button
            type="button"
            className="sb-toggle"
            onClick={() => saveCollapsed(true)}
            title={t("sidebar.collapse")}
            aria-label={t("sidebar.collapse")}
            aria-expanded
          >
            {I.menu}
          </button>
        )}
        <button
          type="button"
          className="sb-tour-btn"
          onClick={onRestartTour}
          title={t("onboarding.restart")}
          aria-label={t("onboarding.restart")}
        >
          <span className="sb-tour-ic">{I.tour}</span>
          <span className="sb-tour-label">{t("onboarding.restartShort")}</span>
        </button>
        <VoiceToggle />
      </div>

      <div className="sb-shell" ref={shellRef}>
        <div className="sb-group-label">{t("sidebar.workspace")}</div>
        <nav className="sb-nav">
          {TABS.map((tab) => (
            <Fragment key={tab.key}>
              <button
                className={`sb-link${activeKey === tab.key ? " is-active" : ""}`}
                onClick={() => go(tab)}
                title={t(tab.labelKey)}
              >
                <span className="sb-link-ic">{tab.icon}</span>
                <span className="sb-link-label">{t(tab.labelKey)}</span>
              </button>
              {tab.key === "/homework" && activeKey === "/homework" && !collapsed ? <SidebarHomework /> : null}
            </Fragment>
          ))}
        </nav>

        <div className="sb-group-label sb-group-label--gap">{t("sidebar.study")}</div>

        {/* Course Materials (was Aquarius's "syllabus") — the real panel, bridged to Learning Mode */}
        <div
          className={`sb-section sb-section--progress${openProgress ? " is-open" : ""}${
            openProgress && progressHeight != null ? " is-sized" : ""
          }`}
          style={openProgress && progressHeight != null ? { ["--sb-progress-h" as string]: `${progressHeight}px` } : undefined}
        >
          <button className="sb-section-head" onClick={toggleProgress} aria-expanded={openProgress}>
            <span className="sb-link-ic">{I.progress}</span>
            <span className="sb-link-label">{t("sidebar.courseMaterials")}</span>
            <span className="sb-caret">{I.chevron}</span>
          </button>
          <div className="sb-section-body">
            <div className="sb-progress-embed" data-onboarding="learning-progress" ref={progressEmbedRef}>
              <LearningBarPanel
                variant="embed"
                studentId={studentId}
                onOutlineSectionPreview={previewSection}
                currentSection={bridge.currentSection}
              />
              <div
                className="sb-progress-resize"
                role="separator"
                aria-orientation="horizontal"
                aria-label={t("sidebar.resizeProgress")}
                title={t("sidebar.resizeProgress")}
                tabIndex={0}
                onPointerDown={onProgressResizePointerDown}
                onPointerMove={onProgressResizePointerMove}
                onPointerUp={endProgressResize}
                onPointerCancel={endProgressResize}
                onDoubleClick={resetProgressHeight}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                  e.preventDefault();
                  const embed = progressEmbedRef.current;
                  const base = progressHeight ?? embed?.getBoundingClientRect().height ?? PROGRESS_MIN_H;
                  const delta = e.key === "ArrowDown" ? 32 : -32;
                  const next = clampProgressHeight(base + delta);
                  setProgressHeight(next);
                  writeSidebarProgressHeight(next);
                }}
              />
            </div>
          </div>
        </div>

        {/* History (our "recent") */}
        {SHOW_HISTORY ? (
          <div
            className={`sb-section sb-section--hist${openHistory ? " is-open" : ""}`}
            data-onboarding="history"
          >
            <button ref={historyHeadRef} className="sb-section-head" onClick={toggleHistory} aria-expanded={openHistory}>
              <span className="sb-link-ic">{I.history}</span>
              <span className="sb-link-label">{t("sidebar.history")}</span>
              <span className="sb-caret">{I.chevron}</span>
            </button>
            <div className="sb-section-body">
              {user ? <SidebarHistory /> : <div className="sb-empty">{t("sidebar.signInHistory")}</div>}
            </div>
          </div>
        ) : null}
      </div>

      <div className="sb-footer">
        {loading ? null : (
          <button
            type="button"
            className="sb-link sb-feedback"
            onClick={() => openFeedback()}
            title={t("feedback.sidebarItem")}
            aria-label={t("feedback.sidebarItem")}
          >
            <span className="sb-link-ic">{I.feedback}</span>
            <span className="sb-link-label">{t("feedback.sidebarItem")}</span>
          </button>
        )}
        {loading ? null : user ? (
          <div className="sb-user">
            <button
              type="button"
              className={`sb-avatar-btn${activeKey === "/profile" ? " is-active" : ""}`}
              onClick={goProfile}
              title={t("sidebar.profile")}
              aria-label={t("sidebar.profile")}
            >
              {user.photoURL ? (
                <img src={user.photoURL} alt="" className="sb-avatar" referrerPolicy="no-referrer" />
              ) : (
                <span className="sb-avatar sb-avatar--empty">
                  {(user.displayName || user.email || "?").slice(0, 1).toUpperCase()}
                </span>
              )}
            </button>
            <span className="sb-user-name">{user.isAnonymous ? t("sidebar.guest") : user.displayName || user.email}</span>
            <button className="sb-signout" onClick={logout} title={t("sidebar.signOut")}>
              {t("sidebar.signOut")}
            </button>
          </div>
        ) : (
          <>
            {/* LAYOUT CHANGE (spec §5.2): the old top banner's message lives here now. */}
            <p className="sb-signin-prompt">{t("sidebar.signInPrompt")}</p>
            <button className="sb-signin" onClick={() => setShowSignIn(true)}>
              <span className="sb-link-ic">{I.profile}</span>
              <span className="sb-link-label">{t("sidebar.signIn")}</span>
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
