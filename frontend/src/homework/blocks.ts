export interface Block { start: number; end: number }

const count = (text: string, part: string) => text.split(part).length - 1;

/** True while `text` ends inside a formula or code block, where a blank line does not end the paragraph. */
const isOpen = (text: string) =>
  count(text, "```") % 2 === 1 || count(text, "$$") % 2 === 1 || count(text, "\\[") > count(text, "\\]");

/** Where each paragraph of a Markdown text starts and ends, so one can be edited while the rest stays rendered. */
export function splitBlocks(text: string): Block[] {
  const out: Block[] = [];
  let current: Block | null = null;
  let afterBlank = false;
  let pos = 0;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    if (!line.trim()) {
      afterBlank = true;
    } else {
      // An indented line after a blank one still belongs to the list item above it.
      const continues: boolean =
        current !== null && (!afterBlank || /^(\t| {2,})/.test(line) || isOpen(text.slice(current.start, current.end)));
      if (continues && current) current.end = end;
      else out.push((current = { start: pos, end }));
      afterBlank = false;
    }
    pos = end + 1;
  }
  return out;
}

/** Where in `source` the student clicked, or its end when that cannot be told (formulas, repeated words). */
export function caretFromClick(source: string, x: number, y: number): number {
  const range = document.caretRangeFromPoint?.(x, y);
  const node = range?.startContainer;
  if (!range || node?.nodeType !== Node.TEXT_NODE || node.parentElement?.closest(".katex")) return source.length;
  const whole = node.textContent ?? "";
  const at = source.indexOf(whole);
  return whole.trim() && at >= 0 && source.indexOf(whole, at + 1) < 0 ? at + range.startOffset : source.length;
}
