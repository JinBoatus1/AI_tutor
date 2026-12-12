// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import MarkdownMessage from "../MarkdownMessage";
import { normalizeAiMarkdown } from "./normalizeAiMarkdown";

afterEach(cleanup);

/** Render like the chat does; report KaTeX errors and LaTeX that leaked out as plain text. */
function renderReply(md: string) {
  const { container } = render(<MarkdownMessage>{md}</MarkdownMessage>);
  const errors = container.querySelectorAll(".katex-error").length;
  const plain = container.cloneNode(true) as HTMLElement;
  plain.querySelectorAll(".katex").forEach((k) => k.remove());
  const leaked = /\\(frac|tfrac|left|boxed|begin|vert)\b/.test(plain.textContent ?? "");
  return { container, errors, leaked, text: plain.textContent ?? "" };
}

describe("tutor replies with math render cleanly", () => {
  it("a period right after \\] does not leave the formula open", () => {
    const r = renderReply("Start:\n\\[\nx=1\n\\].\nSo:\n\\[\ny=2\n\\]\nAfter **bold** text.");
    expect(r.errors).toBe(0);
    expect(r.leaked).toBe(false);
    expect(r.container.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(r.container.querySelector("strong")?.textContent).toBe("bold");
  });

  it("a \\\\[4pt] line break inside a formula is not read as \\[", () => {
    const md =
      "Start:\n$$\n\\begin{aligned}\na&=1\\\\[4pt]\nb&=2\n\\end{aligned}\n$$\nSo:\n\\[\ny=2\n\\]\nAfter **bold** text.";
    const r = renderReply(md);
    expect(r.errors).toBe(0);
    expect(r.leaked).toBe(false);
    expect(r.container.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(r.container.querySelector("strong")?.textContent).toBe("bold");
  });

  it("|z| inside a table cell stays in its cell and renders", () => {
    const md = [
      "| ROC | Causal? | Stable? |",
      "|---|---|---|",
      "| \\(|z|>2\\) | Yes | No |",
      "| \\(\\tfrac12<|z|<2\\) | No | **Yes** |",
    ].join("\n");
    const r = renderReply(md);
    expect(r.errors).toBe(0);
    expect(r.leaked).toBe(false);
    const rows = r.container.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelectorAll("td")).toHaveLength(3);
    expect(rows[0].querySelector("td .katex")).not.toBeNull();
  });

  it("#### headings stay one heading", () => {
    const r = renderReply("Intro\n#### (iii) ROC \\(|z|<\\tfrac12\\)\nBody");
    expect(r.container.querySelector("h4")?.textContent).toContain("(iii) ROC");
    expect(r.container.querySelector("h1")).toBeNull();
  });

  it("leaves code and prices alone", () => {
    expect(normalizeAiMarkdown("Use `\\[x\\]` here")).toBe("Use `\\[x\\]` here");
    expect(normalizeAiMarkdown("Code:\n```python\nprint(\"\\(a\\)\")\n```\nDone")).toBe(
      "Code:\n```python\nprint(\"\\(a\\)\")\n```\nDone",
    );
    expect(normalizeAiMarkdown("It costs $5.")).toBe("It costs $5.");
  });

  it("keeps display math inside a list item", () => {
    const r = renderReply("- Step one:\n  \\[\n  a=b\n  \\]\n- Step two");
    expect(r.errors).toBe(0);
    expect(r.container.querySelectorAll("li")).toHaveLength(2);
  });
});
