// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lrtOutcome, sizeAlphaThreshold } from "../../guide/normal";
import LrtLesson from "./LrtLesson";
import { EX } from "./example";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("LrtLesson", () => {
  it("renders nine sections with a quick check in eight of them", () => {
    const { container } = render(<LrtLesson />);
    expect(container.querySelectorAll(".ls-section")).toHaveLength(9);
    expect(container.querySelectorAll(".ls-check")).toHaveLength(8);
    expect(screen.getByText("0/8 checks passed")).toBeTruthy();
  });

  it("counts a correct answer, remembers it, and ignores a wrong one", () => {
    const first = render(<LrtLesson />);
    fireEvent.click(screen.getByRole("button", { name: /^Because 0\.21% is too small/ }));
    expect(screen.getByText("0/8 checks passed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Because x̄ itself is random/ }));
    expect(screen.getByText("1/8 checks passed")).toBeTruthy();
    first.unmount();
    render(<LrtLesson />);
    expect(screen.getByText("1/8 checks passed")).toBeTruthy();
  });

  it("opens the lecture notes at the page a link names", () => {
    const onOpenNotes = vi.fn();
    render(<LrtLesson onOpenNotes={onOpenNotes} />);
    fireEvent.click(screen.getByRole("button", { name: "the notes, page 4" }));
    expect(onOpenNotes).toHaveBeenCalledWith(4);
  });
});

/** Every number the lesson states, recomputed. */
describe("the numbers in the lesson", () => {
  const c5 = (n: number) => sizeAlphaThreshold(EX.mu0, EX.sigma, n, 0.05);
  const power = (n: number, mu1: number = EX.mu1) => lrtOutcome({ mu0: EX.mu0, mu1, sigma: EX.sigma, n, c: c5(n) }).power;

  it("section 3: c = 0.15 gives α ≈ 6.7%, β ≈ 69.1%", () => {
    const o = lrtOutcome({ ...EX, c: 0.15 });
    expect(o.alpha).toBeCloseTo(0.067, 3);
    expect(o.beta).toBeCloseTo(0.691, 3);
  });

  it("section 6: n = 400 gives c ≈ 0.0823", () => {
    expect(c5(400)).toBeCloseTo(0.0822, 3);
  });

  it("section 7: power 26% at n = 100, 80% first reached at n = 619, and ≈ 2,474 days for μ1 = 0.05", () => {
    expect(power(100)).toBeCloseTo(0.26, 2);
    expect(power(618)).toBeLessThan(0.8);
    expect(power(619)).toBeGreaterThanOrEqual(0.8);
    expect(power(2473, 0.05)).toBeLessThan(0.8);
    expect(power(2474, 0.05)).toBeGreaterThanOrEqual(0.8);
  });

  it("section 8: moving c to 0.1355 raises the false-alarm rate to ≈ 8.8%", () => {
    expect(lrtOutcome({ ...EX, mu1: 0.3, c: 0.1355 }).alpha).toBeCloseTo(0.088, 3);
  });
});
