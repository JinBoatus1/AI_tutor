import type { MessageKey } from "../i18n/messages";

export type OnboardingPlacement = "right" | "left" | "top" | "bottom";

export type OnboardingStepDef = {
  id: string;
  target: string;
  titleKey: MessageKey;
  bodyKey: MessageKey;
  placement: OnboardingPlacement;
  /** Other targets to try, in order, when `target` is not on screen. */
  fallbackTargets?: string[];
  /** The step opens or scrolls something first: measure again until it has settled. */
  slow?: boolean;
};

export const ONBOARDING_STEPS: OnboardingStepDef[] = [
  {
    id: "progress",
    target: "learning-progress",
    titleKey: "onboarding.progressTitle",
    bodyKey: "onboarding.progressBody",
    placement: "right",
  },
  {
    id: "history",
    target: "history",
    titleKey: "onboarding.historyTitle",
    bodyKey: "onboarding.historyBody",
    placement: "right",
  },
  {
    id: "new-session",
    target: "new-session",
    titleKey: "onboarding.newSessionTitle",
    bodyKey: "onboarding.newSessionBody",
    placement: "bottom",
  },
  {
    id: "note",
    target: "section-note-panel",
    fallbackTargets: ["section-note"],
    slow: true,
    titleKey: "onboarding.noteTitle",
    bodyKey: "onboarding.noteBody",
    placement: "right",
  },
  {
    id: "problems",
    target: "learning-progress",
    fallbackTargets: ["chapter-practice"],
    slow: true,
    titleKey: "onboarding.problemsTitle",
    bodyKey: "onboarding.problemsBody",
    placement: "right",
  },
  {
    id: "chat",
    target: "chat-panel",
    titleKey: "onboarding.chatTitle",
    bodyKey: "onboarding.chatBody",
    placement: "left",
  },
];

/**
 * The IEOR 4709 tour: the lecture list, then Lecture 8's lesson — the switch to the notes,
 * a practice problem, the ask-the-tutor example — and the chat. The "lesson" step opens
 * Lecture 8 (see BookOnboarding.lessonSection).
 */
export const IEOR4709_ONBOARDING_STEPS: OnboardingStepDef[] = [
  {
    id: "progress",
    target: "learning-progress",
    titleKey: "onboarding.lecturesTitle",
    bodyKey: "onboarding.lecturesBody",
    placement: "right",
  },
  {
    id: "history",
    target: "history",
    titleKey: "onboarding.historyTitle",
    bodyKey: "onboarding.historyBody",
    placement: "right",
  },
  {
    id: "new-session",
    target: "new-session",
    titleKey: "onboarding.newSessionTitle",
    bodyKey: "onboarding.newSessionBody",
    placement: "bottom",
  },
  {
    id: "lesson",
    target: "lesson-toc",
    titleKey: "onboarding.lessonTitle",
    bodyKey: "onboarding.lessonBody",
    placement: "right",
    slow: true,
  },
  {
    id: "reading-mode",
    target: "reading-mode",
    titleKey: "onboarding.readingModeTitle",
    bodyKey: "onboarding.readingModeBody",
    placement: "bottom",
  },
  {
    id: "lesson-practice",
    target: "lesson-practice",
    titleKey: "onboarding.lessonPracticeTitle",
    bodyKey: "onboarding.lessonPracticeBody",
    placement: "right",
    slow: true,
  },
  {
    id: "lesson-ask",
    target: "lesson-ask",
    titleKey: "onboarding.lessonAskTitle",
    bodyKey: "onboarding.lessonAskBody",
    placement: "right",
    slow: true,
  },
  {
    id: "chat",
    target: "chat-panel",
    titleKey: "onboarding.courseChatTitle",
    bodyKey: "onboarding.courseChatBody",
    placement: "left",
  },
];

/** Lesson elements a step scrolls into view before spotlighting them. */
export const LESSON_STEP_SCROLL_TARGETS: Record<string, string> = {
  lesson: "lesson-toc",
  "lesson-practice": "lesson-practice",
  "lesson-ask": "lesson-ask",
};
