const DONE_PREFIX = "ai_tutor_onboarding_done";

/**
 * Where "this tour was seen" is kept, per account (or guest) and per tour. `tourBookId` is
 * the book whose own tour it is; the default tour (FOCS and books without their own) keeps
 * the original key, so people who finished it are not shown it again.
 */
export function onboardingStorageKey(
  userUid: string | null,
  guestStudentId: string,
  tourBookId: string | null = null,
): string {
  const base = userUid ? `${DONE_PREFIX}_${userUid}` : `${DONE_PREFIX}_guest_${guestStudentId}`;
  return tourBookId ? `${base}__${tourBookId}` : base;
}

export function readOnboardingDone(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeOnboardingDone(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    /* ignore */
  }
}

export const ONBOARDING_PREPARE_EVENT = "ai-tutor-onboarding-prepare";

export function emitOnboardingPrepare(): void {
  window.dispatchEvent(new Event(ONBOARDING_PREPARE_EVENT));
}

export const ONBOARDING_STEP_EVENT = "ai-tutor-onboarding-step";

export function emitOnboardingStep(stepId: string): void {
  window.dispatchEvent(new CustomEvent(ONBOARDING_STEP_EVENT, { detail: { stepId } }));
}

export const ONBOARDING_NOTE_READY_EVENT = "ai-tutor-onboarding-note-ready";

export function emitOnboardingNoteReady(): void {
  window.dispatchEvent(new Event(ONBOARDING_NOTE_READY_EVENT));
}

export const ONBOARDING_PROBLEMS_READY_EVENT = "ai-tutor-onboarding-problems-ready";

export function emitOnboardingProblemsReady(): void {
  window.dispatchEvent(new Event(ONBOARDING_PROBLEMS_READY_EVENT));
}

export const ONBOARDING_LESSON_READY_EVENT = "ai-tutor-onboarding-lesson-ready";

export function emitOnboardingLessonReady(): void {
  window.dispatchEvent(new Event(ONBOARDING_LESSON_READY_EVENT));
}

export const ONBOARDING_EXPAND_PATHS_EVENT = "ai-tutor-onboarding-expand-paths";

export function emitOnboardingExpandPaths(paths: string[]): void {
  window.dispatchEvent(new CustomEvent(ONBOARDING_EXPAND_PATHS_EVENT, { detail: { paths } }));
}

export const ONBOARDING_FINISHED_EVENT = "ai-tutor-onboarding-finished";

export function emitOnboardingFinished(): void {
  window.dispatchEvent(new Event(ONBOARDING_FINISHED_EVENT));
}
