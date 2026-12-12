import { useMemo, type ComponentProps } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { normalizeAiMarkdown } from "./markdown/normalizeAiMarkdown";

/**
 * Turn consecutive outline lines like "8.1 Title (pp. …)" into a GFM list so list-item clicks work.
 */
function promoteOutlineLinesToList(text: string): string {
  const isOutlineLine = (line: string) => {
    const t = line.trim();
    if (!t) return false;
    return /^\d+(?:\.\d+)*\s+\S/.test(t);
  };
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (isOutlineLine(lines[i])) {
      const block: string[] = [];
      while (i < lines.length && isOutlineLine(lines[i])) {
        block.push(`- ${lines[i].trim()}`);
        i++;
      }
      out.push(block.join("\n"));
    } else {
      out.push(lines[i]);
      i++;
    }
  }
  return out.join("\n");
}

export interface MarkdownMessageProps {
  children: string;
  className?: string;
  /** If set, each list item becomes clickable to insert plain text (e.g. fill the chat input). */
  onPickLine?: (plainText: string) => void;
}

/** Chat bubble: Markdown (GFM, headings, etc.) + KaTeX ($...$ / $$...$$). */
export default function MarkdownMessage({
  children,
  className,
  onPickLine,
}: MarkdownMessageProps) {
  const raw = typeof children === "string" ? children : String(children ?? "");
  const content = useMemo(() => {
    let s = normalizeAiMarkdown(raw);
    if (onPickLine) s = promoteOutlineLinesToList(s);
    return s;
  }, [raw, onPickLine]);

  const components = useMemo(() => {
    if (!onPickLine) return undefined;

    const Li = (props: ComponentProps<"li"> & { node?: unknown }) => {
      const { children: liChildren, className: liClass, node: _node, ...rest } = props;
      return (
        <li {...rest} className={["markdown-pickable-li", liClass].filter(Boolean).join(" ")}>
          <span
            className="markdown-pickable-hit"
            role="button"
            tabIndex={0}
            title="Click to insert into the question box"
            onClick={(e) => {
              const t = (e.currentTarget as HTMLElement).textContent
                ?.replace(/\s+/g, " ")
                .trim();
              if (t) onPickLine(t);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                const t = (e.currentTarget as HTMLElement).textContent
                  ?.replace(/\s+/g, " ")
                  .trim();
                if (t) onPickLine(t);
              }
            }}
          >
            {liChildren}
          </span>
        </li>
      );
    };

    return { li: Li };
  }, [onPickLine]);

  const rootClass = [
    className ?? "markdown-message",
    onPickLine ? "markdown-message--pickable" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootClass}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]}
        rehypePlugins={[
          [
            rehypeKatex,
            {
              strict: false,
              throwOnError: false,
              trust: true,
            },
          ],
        ]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
