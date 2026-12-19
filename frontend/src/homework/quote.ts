const closestKatex = (node: Node): Element | null => {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest(".katex-display") ?? el?.closest(".katex") ?? null;
};

/**
 * The selected passage as Markdown. Plain Selection.toString() is useless for math: KaTeX keeps
 * each formula in the page several times over, so the LaTeX source is taken from its annotation.
 */
export function rangeToMarkdown(range: Range): string {
  const whole = range.cloneRange();
  // Half a formula has no source of its own; take all of it.
  const start = closestKatex(whole.startContainer);
  const end = closestKatex(whole.endContainer);
  if (start) whole.setStartBefore(start);
  if (end) whole.setEndAfter(end);

  const box = document.createElement("div");
  box.append(whole.cloneContents());
  const replaceMath = (selector: string, open: string, close: string) => {
    for (const el of box.querySelectorAll(selector)) {
      const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
      if (tex) el.replaceWith(`${open}${tex}${close}`);
    }
  };
  // remark-math only treats $$ as display math when the fences are on their own lines.
  replaceMath(".katex-display", "\n\n$$\n", "\n$$\n\n");
  replaceMath(".katex", "$", "$");
  for (const el of box.querySelectorAll("p, li, h1, h2, h3, h4, tr, br")) el.append("\n");
  return (box.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
