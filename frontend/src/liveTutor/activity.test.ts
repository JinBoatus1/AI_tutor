import { describe, expect, it } from "vitest";
import { IdleSchedule, changedFraction, speakable, toGray } from "./activity";

describe("changedFraction", () => {
  it("is 0 for identical frames and counts only big changes", () => {
    const a = new Uint8Array([10, 10, 10, 10]);
    expect(changedFraction(a, a)).toBe(0);
    const b = new Uint8Array([10, 20, 200, 10]); // +10 is noise, +190 is motion
    expect(changedFraction(a, b)).toBe(0.25);
  });

  it("toGray maps white and black", () => {
    const g = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]));
    expect(g[0]).toBeGreaterThan(250);
    expect(g[1]).toBe(0);
  });
});

describe("IdleSchedule", () => {
  it("fires after the threshold, then backs off, and resets on activity", () => {
    const s = new IdleSchedule(60_000, 0);
    expect(s.due(59_000)).toBe(false);
    expect(s.due(60_000)).toBe(true);
    s.prompted(60_000);
    expect(s.due(150_000)).toBe(false); // next one waits 2x
    expect(s.due(180_000)).toBe(true);
    s.prompted(180_000);
    expect(s.nextDueAt()).toBe(180_000 + 240_000);
    s.activity(200_000);
    expect(s.idleFor(230_000)).toBe(30_000);
    expect(s.nextDueAt()).toBe(260_000);
  });
});

describe("speakable", () => {
  it("drops markdown and reads simple LaTeX as words", () => {
    expect(speakable("**Try** factoring $x^2 - 5x + 6$.")).toBe("Try factoring x squared - 5x + 6.");
    expect(speakable("Is it $\\frac{1}{2}$?")).toBe("Is it 1 over 2?");
  });
});
