import { isProblemsSection } from "../practice/isProblemsSection";

/** Chapter token (e.g. "5") from "5.1 Foo" or "5 Induction…", or null. */
export function chapterOfSectionTitle(title: string | null | undefined): string | null {
  if (!title) return null;
  const first = title.trim().split(/\s+/)[0] ?? "";
  const m = first.match(/^(\d+)/);
  return m ? m[1] : null;
}

/** The book's walkthrough for this section's chapter, or null. Problems sections keep practice mode. */
export function guideForSection<G extends { chapter: string }>(
  guides: readonly G[] | undefined,
  title: string | null | undefined,
): G | null {
  if (!guides || !title || isProblemsSection(title)) return null;
  const chapter = chapterOfSectionTitle(title);
  return guides.find((g) => g.chapter === chapter) ?? null;
}
