import { lazy } from "react";
import focsTree from "../data/focsTree.json";
import lathiTree from "../data/lathiTree.json";
import elen4810Tree from "../data/elen4810Tree.json";
import ieor4709Tree from "../data/ieor4709Tree.json";
import { FOCS_SECTION_NOTES } from "../data/focsSectionNotes";
import { FOCS_PRACTICE_SETS } from "../data/practice/focsSets";
import { INDUCTION_GUIDE } from "../guide/inductionGuide";
import {
  ONBOARDING_NOTE_SECTION,
  ONBOARDING_PROBLEMS_SECTION,
  ONBOARDING_INDUCTION_EXPAND_PATHS,
  ONBOARDING_IEOR4709_LESSON_SECTION,
} from "../onboarding/onboardingDemoSection";
import { IEOR4709_ONBOARDING_STEPS, ONBOARDING_STEPS, type OnboardingStepDef } from "../onboarding/onboardingSteps";
import type { OutlineSectionPreviewDetail } from "../LearningBarPanel";
import type { SectionNote } from "../utils/sectionNotes";
import type { PracticeSet } from "../practice/types";
import type { GuideScript } from "../guide/types";
import type { LessonDef } from "../lessons/types";
import { LEARNING_CHAT_EXAMPLES } from "../learningChatExamples";

export type TextbookTreeRoot = Record<string, unknown>;

/** Where a chapter's practice set hangs off the outline. */
export type PracticeAnchor = { kind: "problems_section" } | { kind: "chapter" };

/**
 * The book's guided tour and the sections it drives the student to. Book-specific by
 * nature — the FOCS tour opens "1.2 Speed Dating" and "5.3 Problems", the IEOR 4709 tour
 * opens Lecture 8's lesson. A book without this gets the default steps, with nothing opened.
 */
export interface BookOnboarding {
  /** The tour's steps; the default (FOCS) steps when absent. */
  steps?: OnboardingStepDef[];
  /** Opened by the "note" step, with its study note. */
  noteSection?: OutlineSectionPreviewDetail;
  /** Opened by the "problems" step, after expanding `expandPaths`. */
  problemsSection?: OutlineSectionPreviewDetail;
  expandPaths?: string[];
  /** A section with a lesson, opened by the "lesson" step. */
  lessonSection?: OutlineSectionPreviewDetail;
}

/** A starter prompt shown above the empty Learning Mode chat. */
export interface ChatExample {
  id: string;
  label: string;
  sendText: string;
}

export interface BookDef {
  id: string;
  /** Label in the textbook picker. */
  shortLabel: string;
  practiceAnchor: PracticeAnchor;
  tree: TextbookTreeRoot;
  sectionNotes: Record<string, SectionNote>;
  practiceSets: Record<string, PracticeSet>;
  guides?: GuideScript[];
  /** Full-page lessons, one per chapter. A lecture with a lesson opens in Lesson mode. */
  lessons?: LessonDef[];
  onboarding?: BookOnboarding;
  /** Starter prompts above the empty Learning Mode chat. A book without them shows none. */
  chatExamples?: readonly ChatExample[];
}

export const DEFAULT_BOOK_ID = "ieor4709";

export const BOOKS: Record<string, BookDef> = {
  focs: {
    id: "focs",
    shortLabel: "FOCS",
    practiceAnchor: { kind: "problems_section" },
    tree: focsTree as TextbookTreeRoot,
    sectionNotes: FOCS_SECTION_NOTES,
    practiceSets: FOCS_PRACTICE_SETS,
    guides: [INDUCTION_GUIDE],
    onboarding: {
      noteSection: ONBOARDING_NOTE_SECTION,
      problemsSection: ONBOARDING_PROBLEMS_SECTION,
      expandPaths: ONBOARDING_INDUCTION_EXPAND_PATHS,
    },
    chatExamples: LEARNING_CHAT_EXAMPLES,
  },
  lathi: {
    id: "lathi",
    shortLabel: "Signals",
    practiceAnchor: { kind: "chapter" },
    tree: lathiTree as TextbookTreeRoot,
    sectionNotes: {},
    practiceSets: {},
  },
  ieor4709: {
    id: "ieor4709",
    shortLabel: "IEOR 4709",
    practiceAnchor: { kind: "chapter" },
    tree: ieor4709Tree as TextbookTreeRoot,
    sectionNotes: {},
    practiceSets: {},
    lessons: [
      {
        chapter: "8",
        title: "The likelihood ratio test",
        Component: lazy(() => import("../lessons/lrt/LrtLesson")),
      },
    ],
    onboarding: {
      steps: IEOR4709_ONBOARDING_STEPS,
      lessonSection: ONBOARDING_IEOR4709_LESSON_SECTION,
    },
    chatExamples: [
      {
        id: "ieor4709-mle",
        label: "What is a maximum likelihood estimator?",
        sendText: "What is a maximum likelihood estimator?",
      },
      {
        id: "ieor4709-ar1",
        label: "When is an AR(1) model stationary?",
        sendText: "When is an AR(1) model stationary?",
      },
    ],
  },
  elen4810: {
    id: "elen4810",
    shortLabel: "DSP",
    practiceAnchor: { kind: "chapter" },
    tree: elen4810Tree as TextbookTreeRoot,
    sectionNotes: {},
    practiceSets: {},
    chatExamples: [
      {
        id: "elen4810-lti",
        label: "What makes a discrete-time system LTI?",
        sendText: "What makes a discrete-time system linear and time-invariant?",
      },
      {
        id: "elen4810-convolution",
        label: "How do I compute a discrete-time convolution?",
        sendText: "How do I compute the convolution of two discrete-time signals?",
      },
    ],
  },
};

export function isBuiltinBook(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(BOOKS, id);
}

export function getBook(id: string): BookDef {
  return BOOKS[id] ?? BOOKS[DEFAULT_BOOK_ID];
}

/** The book with this id, or null if it is not a registered builtin.
 *  Use this — not getBook — whenever "no such book" must stay distinguishable from
 *  "the default book". getBook's fallback is for callers that genuinely want a default,
 *  and it cannot tell an uploaded book's id from focs. */
export function tryGetBook(id: string): BookDef | null {
  return BOOKS[id] ?? null;
}

export function builtinBookOptions(): { id: string; linkLabel: string }[] {
  return Object.values(BOOKS).map((b) => ({ id: b.id, linkLabel: b.shortLabel }));
}

/** The tour for a book: its own steps, or the default ones. */
export function onboardingStepsFor(id: string): OnboardingStepDef[] {
  return tryGetBook(id)?.onboarding?.steps ?? ONBOARDING_STEPS;
}
