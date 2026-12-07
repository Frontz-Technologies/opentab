// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AiMarkdown } from "../components/ai/ai-markdown";

function renderMarkdown(content: string) {
  return render(<AiMarkdown content={content} />).container;
}

describe("AiMarkdown", () => {
  it("does not render img elements from image markdown", () => {
    const container = renderMarkdown("![x](https://example.test/p.png)");
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders links as plain text with the URL shown", () => {
    const container = renderMarkdown("[a](https://example.test)");
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("a");
    expect(container.textContent).toContain("https://example.test");
  });

  it("renders bare URLs as plain text (GFM autolink)", () => {
    const container = renderMarkdown("see https://example.test/page now");
    expect(container.querySelector("a[href]")).toBeNull();
    const count =
      container.textContent!.split("https://example.test/page").length - 1;
    expect(count).toBe(1);
  });

  it("does not render raw HTML script tags", () => {
    const container = renderMarkdown("hello\n\n<script>alert(1)</script>");
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("hello");
  });

  it("does not render raw HTML img with onerror", () => {
    const container = renderMarkdown('<img src="x" onerror="alert(1)">');
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });

  it("does not render javascript: links", () => {
    const container = renderMarkdown("[click](javascript:alert(1))");
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("[href]")).toBeNull();
  });

  it("does not render reference-style images", () => {
    const container = renderMarkdown(
      "![logo][ref]\n\n[ref]: https://example.test/logo.png",
    );
    expect(container.querySelector("img")).toBeNull();
  });

  it("still renders plain formatting like bold", () => {
    const container = renderMarkdown("**bold** text");
    const strong = container.querySelector("strong");
    expect(strong).not.toBeNull();
    expect(strong!.textContent).toBe("bold");
  });
});
