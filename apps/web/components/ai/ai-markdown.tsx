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
    <div className="prose prose-invert prose-p:my-0 prose-pre:my-3 prose-pre:max-w-full prose-pre:overflow-x-auto prose-code:text-[0.85em] max-w-none text-sm [overflow-wrap:anywhere] text-on-surface">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        disallowedElements={["img"]}
        components={{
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
