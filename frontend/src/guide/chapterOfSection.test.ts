import { describe, it, expect } from "vitest";
import { BOOKS } from "../books/registry";
import { chapterOfSectionTitle, guideForSection } from "./chapterOfSection";

describe("guideForSection", () => {
  const focs = BOOKS.focs.guides;
  const ieor = BOOKS.ieor4709.guides;

  it("opens the FOCS induction walkthrough on Chapter 5 sections except Problems", () => {
    expect(guideForSection(focs, '5 Induction: Proving "FOR ALL ..." ')?.chapter).toBe("5");
    expect(guideForSection(focs, "5.1 Ordinary Induction")?.chapter).toBe("5");
    expect(guideForSection(focs, "5.2 Induction and Well-ordering")?.chapter).toBe("5");
    expect(guideForSection(focs, "5.3 Problems")).toBeNull();
  });

  it("finds nothing for other chapters or no section", () => {
    expect(guideForSection(focs, "4.6 Problems")).toBeNull();
    expect(guideForSection(focs, "6.3 Strong Induction")).toBeNull();
    expect(guideForSection(focs, null)).toBeNull();
    expect(guideForSection(undefined, "5.1 Ordinary Induction")).toBeNull();
  });

  it("finds no step walkthrough in IEOR 4709 (its lectures use full-page lessons)", () => {
    expect(guideForSection(ieor, "8 Likelihood Ratio Tests")).toBeNull();
  });

  it("chapterOfSectionTitle extracts chapter token", () => {
    expect(chapterOfSectionTitle("5.1 Ordinary Induction")).toBe("5");
    expect(chapterOfSectionTitle('5 Induction: Proving "FOR ALL ..." ')).toBe("5");
    expect(chapterOfSectionTitle("8 Likelihood Ratio Tests")).toBe("8");
  });
});
