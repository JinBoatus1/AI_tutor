/**
 * Clean up a tutor reply before react-markdown + remark-math render it.
 *
 * The model writes LaTeX with \( \), \[ \], $ and $$, often mixed. remark-math only knows $ / $$,
 * and a single unbalanced delimiter flips everything after it (text shown as red KaTeX errors,
 * formulas shown as raw LaTeX). So the reply is scanned once, left to right, into text / math /
 * code pieces; delimiters are recognised only outside math and code, a backslash delimiter only
 * when it is not itself escaped (so `\\[4pt]` inside a formula is a line break, not `\[`), and the
 * text-only fixes run on text pieces alone.
 */

type Piece =
  | { kind: "text"; value: string }
  | { kind: "code"; value: string }
  | { kind: "math"; display: boolean; value: string };

/** True when the character at `i` is preceded by an odd number of backslashes (i.e. escaped). */
function isEscaped(s: string, i: number): boolean {
  let n = 0;
  for (let j = i - 1; j >= 0 && s[j] === "\\"; j--) n++;
  return n % 2 === 1;
}

/** Index of the next unescaped `close` at or after `from`, or -1. */
function findClose(s: string, close: string, from: number): number {
  let i = from;
  while (i < s.length) {
    const j = s.indexOf(close, i);
    if (j < 0) return -1;
    // The closer's first character must not be escaped: `\\]` is a line break then "]", `\$` a dollar.
    if (!isEscaped(s, j)) return j;
    i = j + 1;
  }
  return -1;
}

function splitPieces(s: string): Piece[] {
  const out: Piece[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", value: text });
    text = "";
  };
  let i = 0;
  while (i < s.length) {
    const atLineStart = i === 0 || s[i - 1] === "\n";
    // Fenced code block: keep verbatim.
    if (atLineStart && s.startsWith("```", i)) {
      const end = s.indexOf("\n```", i + 3);
      const stop = end < 0 ? s.length : s.indexOf("\n", end + 4) < 0 ? s.length : s.indexOf("\n", end + 4);
      flush();
      out.push({ kind: "code", value: s.slice(i, stop) });
      i = stop;
      continue;
    }
    // Inline code.
    if (s[i] === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i && !s.slice(i, end).includes("\n\n")) {
        flush();
        out.push({ kind: "code", value: s.slice(i, end + 1) });
        i = end + 1;
        continue;
      }
    }
    if (!isEscaped(s, i)) {
      let open = "";
      let close = "";
      let display = false;
      if (s.startsWith("\\[", i)) [open, close, display] = ["\\[", "\\]", true];
      else if (s.startsWith("\\(", i)) [open, close, display] = ["\\(", "\\)", false];
      else if (s.startsWith("$$", i)) [open, close, display] = ["$$", "$$", true];
      else if (s[i] === "$") [open, close, display] = ["$", "$", false];
      if (open) {
        const end = findClose(s, close, i + open.length);
        const inner = end < 0 ? "" : s.slice(i + open.length, end);
        // A lone `$` (a price, "$5") or an inline formula spanning a blank line is not math.
        const plausible = end >= 0 && inner.trim() !== "" && (display || !inner.includes("\n\n"));
        if (plausible) {
          flush();
          out.push({ kind: "math", display, value: inner.trim() });
          i = end + close.length;
          continue;
        }
      }
    }
    text += s[i];
    i++;
  }
  flush();
  return out;
}

/** Ensure a newline before ## / ### that the model glued onto the previous line ("text### Title"). */
function ensureHeaderNewlines(text: string): string {
  return text.replace(/([^\n#])(#{1,6}\s)/g, "$1\n$2");
}

/** Split squashed GFM table rows where `||` glued two rows together. Only on table lines. */
function splitSquashedTableRows(text: string): string {
  return text
    .split("\n")
    .map((line) => (/^\s*\|/.test(line) && line.includes("||") ? line.replace(/\|\|/g, "|\n|") : line))
    .join("\n");
}

/** Inside a table row a `|` would end the cell, so spell absolute values / norms without it. */
function pipeSafe(tex: string): string {
  return tex.replace(/\\\|/g, "\\Vert ").replace(/(^|[^\\])\|/g, "$1\\vert ").replace(/(^|[^\\])\|/g, "$1\\vert ");
}

export function normalizeAiMarkdown(raw: string): string {
  let s = raw;
  // If the whole reply is wrapped in ``` / ```markdown fences, unwrap so it is not one code block.
  const fenced = s.trim().match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
  if (fenced) s = fenced[1].trim();

  let out = "";
  for (const p of splitPieces(s)) {
    if (p.kind === "text") {
      out += splitSquashedTableRows(ensureHeaderNewlines(p.value));
    } else if (p.kind === "code") {
      out += p.value;
    } else {
      const lineSoFar = out.slice(out.lastIndexOf("\n") + 1);
      const inTableRow = /^\s*\|/.test(lineSoFar);
      if (p.display && !inTableRow && lineSoFar.trim() === "") {
        // remark-math needs $$ fences on their own lines (keeping a list item's indent); text after
        // `\]` (often ".") goes on the next line instead of spoiling the closing fence.
        out += `$$\n${lineSoFar}${p.value}\n${lineSoFar}$$\n${lineSoFar}`;
      } else if (p.display && !inTableRow) {
        // Display math in the middle of a line stays inline there, as before.
        out += `$$${p.value.replace(/\n+/g, " ")}$$`;
      } else {
        const tex = inTableRow ? pipeSafe(p.value) : p.value;
        out += `$${tex.replace(/\n+/g, " ")}$`;
      }
    }
  }
  return out;
}
