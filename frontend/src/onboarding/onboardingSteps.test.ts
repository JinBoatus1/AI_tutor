import { describe, expect, it } from "vitest";
import { BOOKS, onboardingStepsFor } from "../books/registry";
import { MESSAGES } from "../i18n/messages";
import { onboardingStorageKey } from "./onboardingStorage";
import { IEOR4709_ONBOARDING_STEPS, LESSON_STEP_SCROLL_TARGETS, ONBOARDING_STEPS } from "./onboardingSteps";

describe("tours per book", () => {
  it("gives IEOR 4709 its own tour and every other book the default one", () => {
    expect(onboardingStepsFor("ieor4709")).toBe(IEOR4709_ONBOARDING_STEPS);
    expect(onboardingStepsFor("focs")).toBe(ONBOARDING_STEPS);
    expect(onboardingStepsFor("lathi")).toBe(ONBOARDING_STEPS);
    expect(onboardingStepsFor("user_abcd1234")).toBe(ONBOARDING_STEPS);
  });

  it("walks the IEOR 4709 tour through Lecture 8's lesson", () => {
    expect(IEOR4709_ONBOARDING_STEPS.map((s) => s.id)).toEqual([
      "progress",
      "history",
      "new-session",
      "lesson",
      "reading-mode",
      "lesson-practice",
      "lesson-ask",
      "chat",
    ]);
    expect(BOOKS.ieor4709.onboarding?.lessonSection?.sectionTitle).toBe("8 Likelihood Ratio Tests");
    expect(BOOKS.ieor4709.lessons?.some((l) => l.chapter === "8")).toBe(true);
    for (const id of Object.keys(LESSON_STEP_SCROLL_TARGETS)) {
      expect(IEOR4709_ONBOARDING_STEPS.some((s) => s.id === id)).toBe(true);
    }
  });

  it("has text for every step of every tour", () => {
    for (const s of [...ONBOARDING_STEPS, ...IEOR4709_ONBOARDING_STEPS]) {
      for (const m of Object.values(MESSAGES)) expect(m[s.titleKey]).toBeTruthy();
      for (const m of Object.values(MESSAGES)) expect(m[s.bodyKey]).toBeTruthy();
    }
  });

  it("remembers a book's own tour apart from the default tour, for guests and users", () => {
    expect(onboardingStorageKey(null, "g1")).toBe("ai_tutor_onboarding_done_guest_g1");
    expect(onboardingStorageKey("u1", "g1")).toBe("ai_tutor_onboarding_done_u1");
    expect(onboardingStorageKey(null, "g1", "ieor4709")).toBe("ai_tutor_onboarding_done_guest_g1__ieor4709");
    expect(onboardingStorageKey("u1", "g1", "ieor4709")).toBe("ai_tutor_onboarding_done_u1__ieor4709");
  });
});
