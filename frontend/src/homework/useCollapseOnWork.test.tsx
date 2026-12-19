// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCollapseOnWork } from "./useCollapseOnWork";

function Page({ enabled, collapse }: { enabled: boolean; collapse: () => void }) {
  useCollapseOnWork(enabled, collapse);
  return (
    <>
      <aside><button>Grades</button></aside>
      <div className="content"><button>Solved</button><p>Some text</p><textarea /></div>
    </>
  );
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.getSelection()?.removeAllRanges();
});

it("collapses on a click or typing in the page, not in the sidebar", () => {
  const collapse = vi.fn();
  render(<Page enabled collapse={collapse} />);
  fireEvent.click(screen.getByText("Grades"));
  vi.runAllTimers();
  expect(collapse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Solved"));
  vi.runAllTimers();
  expect(collapse).toHaveBeenCalledTimes(1);
  fireEvent.input(screen.getByRole("textbox"), { target: { value: "a" } });
  vi.runAllTimers();
  expect(collapse).toHaveBeenCalledTimes(2);
});

it("stays put while text is selected", () => {
  const collapse = vi.fn();
  render(<Page enabled collapse={collapse} />);
  const text = screen.getByText("Some text");
  window.getSelection()?.selectAllChildren(text);
  fireEvent.click(text);
  vi.runAllTimers();
  expect(collapse).not.toHaveBeenCalled();
});

it("does nothing when disabled", () => {
  const collapse = vi.fn();
  render(<Page enabled={false} collapse={collapse} />);
  fireEvent.click(screen.getByText("Solved"));
  vi.runAllTimers();
  expect(collapse).not.toHaveBeenCalled();
});
