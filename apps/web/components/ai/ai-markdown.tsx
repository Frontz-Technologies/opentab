"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type AiMarkdownProps = {
  content: string;
};

/**
 * Model output is untrusted. Images are dropped (the browser would fetch
 * them), raw HTML is skipped, and links render as plain text with the URL
 * shown, so nothing in the answer can be clicked or loaded.
 */
export function AiMarkdown({ content }: AiMarkdownProps) {
  return (
    <div className="prose prose-invert prose-p:my-0 prose-pre:my-3 prose-code:text-[0.85em] max-w-none text-sm [overflow-wrap:anywhere] text-on-surface">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        disallowedElements={["img"]}
        components={{
          // The typography plugin is not installed, so a code block needs its
          // own scrolling: only the block scrolls, not the whole chat.
          pre: ({ children }) => (
            <pre className="my-3 max-w-full overflow-x-auto rounded-lg bg-surface-container-high p-3 text-xs">
              {children}
            </pre>
          ),
          // Words keep whole inside a cell: the table scrolls in its box, and a
          // very long word is cut at a maximum cell width.
          table: ({ children }) => (
            <div className="my-3 max-w-full overflow-x-auto">
              <table className="w-max border-collapse text-xs">
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className="max-w-64 min-w-20 border border-on-surface/10 px-2 py-1 text-left align-top font-semibold [overflow-wrap:break-word]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="max-w-64 min-w-20 border border-on-surface/10 px-2 py-1 align-top [overflow-wrap:break-word]">
              {children}
            </td>
          ),
          a: ({ href, children }) => {
            const label = String(children);
            return (
              <span>
                {children}
                {href && href !== label ? ` (${href})` : null}
              </span>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
