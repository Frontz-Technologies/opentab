import { describe, it, expect } from "vitest";
import { sanitizeUntrusted, untrustedText } from "@/lib/tool-catalogue";

describe("sanitizeUntrusted", () => {
  it("strips hostile markdown/URL input and truncates to max code points", () => {
    const hostile =
      "[click](https://x.test) ![i](https://x.test/a.png)\n" + "x".repeat(500);
    const result = sanitizeUntrusted(hostile);

    expect(result).not.toContain("[");
    expect(result).not.toContain("(");
    expect(result).not.toContain("http");
    expect(result).not.toContain("\n");
    expect(Array.from(result).length).toBeLessThanOrEqual(80);
  });

  it("normalises newlines and tabs to single spaces", () => {
    expect(sanitizeUntrusted("a\nb")).toBe("a b");
    expect(sanitizeUntrusted("a\r\nb")).toBe("a b");
    expect(sanitizeUntrusted("a\tb")).toBe("a b");
  });

  it("removes zero-width space and right-to-left override", () => {
    expect(sanitizeUntrusted("a​b‮c")).toBe("abc");
  });

  it("does not cut an emoji in half at the limit", () => {
    const result = sanitizeUntrusted("😀".repeat(100), 20);

    expect(Array.from(result).length).toBe(20);
    expect(Array.from(result).filter((ch) => ch === "😀")).toHaveLength(17);
    expect(result.endsWith("...")).toBe(true);
  });

  it("keeps Greek text unchanged", () => {
    expect(sanitizeUntrusted("Εταιρεία Πελάτης ΑΕ")).toBe(
      "Εταιρεία Πελάτης ΑΕ",
    );
  });

  it("returns an empty string for empty input", () => {
    expect(sanitizeUntrusted("")).toBe("");
  });

  it("is idempotent over hostile strings", () => {
    const hostileStrings = [
      "[link](http://evil.com) text",
      "<script>alert(1)</script>",
      "&amp; &lt; &gt; &quot;",
      "javascript:alert(1)",
      "www.evil.com/path",
      "`code` and **bold**",
      "| a | b |",
      "\u0000\u0001\u0002 control chars",
      "a".repeat(200),
      "![img](https://x.com/a.png)",
      "<div class='x'>hello</div>",
      "&#x41;&#x42;",
      "a\r\nb\r\nc",
      "‮rtl‬",
      "​zero​width",
      "[markdown](#anchor) [link](https://a.b/c?d=e)",
      "<img src=x onerror=alert(1)>",
      "data:text/html,<script>alert(1)</script>",
      "a\tb\tc\td",
      "Ελληνικά 😀 🎉 test " + "y ".repeat(60),
    ];
    for (const s of hostileStrings) {
      const once = sanitizeUntrusted(s);
      expect(sanitizeUntrusted(once)).toBe(once);
    }
  });

  it("stays stable when removing one thing exposes another", () => {
    const odd = [
      "Acme ht­tps://x.test",
      "Acme ht​tp‍s://x.test/a",
      "ww­w.x.test and ht⁠tps://y.test",
      "a ht(tps://x.test",
      "ht­".repeat(40) + "tps://x.test",
      "x".repeat(75) + " ht­tps://x.test",
    ];
    for (const s of odd) {
      const once = sanitizeUntrusted(s);
      expect(once).not.toMatch(/https?:|www\./i);
      expect(sanitizeUntrusted(once)).toBe(once);
      expect(untrustedText(80).safeParse(once).success).toBe(true);
    }
  });
});

describe("untrustedText", () => {
  it("accepts an already sanitized string", () => {
    expect(untrustedText(80).safeParse("Acme Ltd").success).toBe(true);
  });

  it("rejects a string with a newline or markdown link", () => {
    expect(untrustedText(80).safeParse("a\nb").success).toBe(false);
    expect(untrustedText(80).safeParse("[x](http://y.z)").success).toBe(false);
  });
});
