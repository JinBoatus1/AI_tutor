// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lrtOutcome, sizeAlphaThreshold } from "../../guide/normal";
import LrtLesson, { TUTOR_QUESTION } from "./LrtLesson";
import { EX } from "./example";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("LrtLesson", () => {
  it("renders eleven sections with nine quick checks and two practice problems", () => {
    const { container } = render(<LrtLesson />);
    expect(container.querySelectorAll(".ls-section")).toHaveLength(11);
    expect(container.querySelectorAll(".ls-check")).toHaveLength(11);
    expect(container.querySelectorAll(".ls-practice")).toHaveLength(2);
    expect(screen.getByText("0/11 checks passed")).toBeTruthy();
  });

  it("counts a correct answer, remembers it, and ignores a wrong one", () => {
    const first = render(<LrtLesson />);
    fireEvent.click(screen.getByRole("button", { name: /^Because 0\.21% is too small/ }));
    expect(screen.getByText("0/11 checks passed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Because x̄ itself is random/ }));
    expect(screen.getByText("1/11 checks passed")).toBeTruthy();
    first.unmount();
    render(<LrtLesson />);
    expect(screen.getByText("1/11 checks passed")).toBeTruthy();
  });

  it("explains a recognised mistake in a practice problem, then accepts the right answer", () => {
    render(<LrtLesson />);
    const input = screen.getByRole("textbox", { name: "Answer to Practice 1 · The threshold" });
    fireEvent.change(input, { target: { value: "0.1176" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Check" })[0]);
    expect(screen.getByText(/two-sided cut-off/)).toBeTruthy();
    expect(screen.getByText("0/11 checks passed")).toBeTruthy();
    fireEvent.change(input, { target: { value: "0.3" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Check" })[0]);
    expect(screen.getByText(/Find/)).toBeTruthy();
    fireEvent.change(input, { target: { value: "0.099%" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Check" })[0]);
    expect(screen.getByText("1/11 checks passed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show solution" }));
    expect(screen.getByText(/Standard error/)).toBeTruthy();
  });

  it("sends the example question to the tutor", () => {
    const onAskTutor = vi.fn();
    render(<LrtLesson onAskTutor={onAskTutor} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask the tutor" }));
    expect(onAskTutor).toHaveBeenCalledWith(TUTOR_QUESTION);
    expect(screen.getByText(/appears in the chat panel/)).toBeTruthy();
  });

  it("hides the ask button when there is no tutor to ask", () => {
    render(<LrtLesson />);
    expect(screen.queryByRole("button", { name: "Ask the tutor" })).toBeNull();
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
  it("practice: σ = 1.2, n = 400 gives c ≈ 0.0987 and power ≈ 50.9%; 80% power needs ≈ 891 days", () => {
    const c = sizeAlphaThreshold(0, 1.2, 400, 0.05);
    expect(c).toBeCloseTo(0.0987, 4);
    expect(0.09).toBeLessThan(c);
    const p = (n: number) => lrtOutcome({ mu0: 0, mu1: 0.1, sigma: 1.2, n, c: sizeAlphaThreshold(0, 1.2, n, 0.05) }).power;
    expect(p(400) * 100).toBeCloseTo(50.9, 1);
    expect(p(890)).toBeLessThan(0.8);
    expect(p(891)).toBeGreaterThanOrEqual(0.8);
    const c2 = 1.959964 * 0.06;
    expect(lrtOutcome({ mu0: 0, mu1: 0.1, sigma: 1.2, n: 400, c: c2 }).power * 100).toBeCloseTo(38.5, 1);
  });
});
