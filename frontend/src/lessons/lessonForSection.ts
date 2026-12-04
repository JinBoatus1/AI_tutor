import { chapterOfSectionTitle } from "../guide/chapterOfSection";
import { isProblemsSection } from "../practice/isProblemsSection";

/** The book's lesson for this section's chapter, or null. */
export function lessonForSection<L extends { chapter: string }>(
  lessons: readonly L[] | undefined,
  title: string | null | undefined,
): L | null {
  if (!lessons || !title || isProblemsSection(title)) return null;
  const chapter = chapterOfSectionTitle(title);
  return lessons.find((l) => l.chapter === chapter) ?? null;
}
