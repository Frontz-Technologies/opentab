import { describe, it, expect } from "vitest";
import { isSafeRedirect } from "@/lib/safe-redirect";

describe("isSafeRedirect", () => {
  it.each([
    "https://client.example.com/callback?code=1",
    "http://localhost:6274/callback",
    "com.example.app:/callback",
  ])("allows %s", (url) => {
    expect(isSafeRedirect(url)).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<script>1</script>",
    "vbscript:x",
    "file:///etc/passwd",
    "not a url",
    "",
  ])("refuses %s", (url) => {
    expect(isSafeRedirect(url)).toBe(false);
  });
});
