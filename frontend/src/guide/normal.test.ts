import { describe, expect, it } from "vitest";
import {
  logLikelihoodRatio,
  lrtOutcome,
  normCdf,
  normQuantile,
  sizeAlphaThreshold,
} from "./normal";

describe("normal helpers", () => {
  it("matches standard table values", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.645)).toBeCloseTo(0.95, 3);
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3);
    expect(normQuantile(0.95)).toBeCloseTo(1.6449, 3);
    expect(normQuantile(0.8)).toBeCloseTo(0.8416, 3);
  });
});

/** The walkthrough's worked example: μ0=0, μ1=0.1, σ=1, n=100, α=0.05, x̄=0.21. */
describe("the Lecture 8 worked example", () => {
  const base = { mu0: 0, mu1: 0.1, sigma: 1, n: 100 };

  it("puts the size-5% threshold at 0.1645 regardless of μ1", () => {
    expect(sizeAlphaThreshold(0, 1, 100, 0.05)).toBeCloseTo(0.1645, 3);
  });

  it("has power ≈ 26% at n = 100", () => {
    const o = lrtOutcome({ ...base, c: sizeAlphaThreshold(0, 1, 100, 0.05) });
    expect(o.alpha).toBeCloseTo(0.05, 4);
    expect(o.power).toBeCloseTo(0.26, 2);
  });

  it("needs n ≈ 619 for 80% power", () => {
    const power = (n: number) => lrtOutcome({ ...base, n, c: sizeAlphaThreshold(0, 1, n, 0.05) }).power;
    expect(power(618)).toBeLessThan(0.8);
    expect(power(619)).toBeGreaterThanOrEqual(0.8);
  });

  it("gives Λ ≈ 4.95 at x̄ = 0.21 against a threshold k ≈ 3.14", () => {
    expect(Math.exp(logLikelihoodRatio(base, 0.21))).toBeCloseTo(4.95, 2);
    expect(Math.exp(lrtOutcome({ ...base, c: 0.1645 }).logK)).toBeCloseTo(3.14, 2);
  });
});
