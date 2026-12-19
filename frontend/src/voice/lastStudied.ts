import { getTextbookLinkLabel, hasChosenTextbook, readSelectedTextbookId } from "../learningTextbooks";
import type { CurrentSection } from "../utils/currentSection";

export interface LastStudied {
  bookId: string;
  label: string;
  section: CurrentSection | null;
}

const STORAGE_KEY = "ai_tutor_last_studied";

/** Remember the section on screen in Learning Mode, so the next visit can offer to continue it. */
export function writeLastStudied(section: CurrentSection): void {
  try {
    const last: LastStudied = { bookId: section.bookId, label: getTextbookLinkLabel(section.bookId), section };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(last));
  } catch {
    /* storage unavailable */
  }
}

/** The course to continue: the selected one, if the student ever chose or opened it. */
export function readLastStudied(): LastStudied | null {
  const bookId = readSelectedTextbookId();
  try {
    const last = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as LastStudied | null;
    if (last?.bookId === bookId && last.label && last.section?.title) return last;
  } catch {
    /* unreadable: fall through */
  }
  const label = getTextbookLinkLabel(bookId);
  // An uploaded book has no name until the list of uploads arrives.
  return hasChosenTextbook() && label !== bookId ? { bookId, label, section: null } : null;
}
