import { describe, expect, it } from "vitest";
import { BOOKS } from "../books/registry";
import { lessonForSection } from "./lessonForSection";

describe("lessonForSection", () => {
  const lessons = BOOKS.ieor4709.lessons;

  it("opens the likelihood ratio lesson on IEOR 4709 Lecture 8 only", () => {
    expect(lessonForSection(lessons, "8 Likelihood Ratio Tests")?.title).toBe("The likelihood ratio test");
    expect(lessonForSection(lessons, "9 Likelihood Ratio Statistics and p-Values")).toBeNull();
    expect(lessonForSection(lessons, null)).toBeNull();
  });

  it("finds nothing in books without lessons", () => {
    expect(BOOKS.focs.lessons).toBeUndefined();
    expect(lessonForSection(BOOKS.focs.lessons, "8.1 Anything")).toBeNull();
  });

  it("is keyed to a lecture that exists in the course tree", () => {
    const titles = Object.keys(BOOKS.ieor4709.tree);
    for (const l of lessons ?? []) {
      expect(titles.some((t) => t.startsWith(`${l.chapter} `))).toBe(true);
    }
  });
});
