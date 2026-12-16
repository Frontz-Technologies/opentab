import { describe, it, expect } from "vitest";
import { checkPdfUrl } from "@/lib/document-fetch";

describe("checkPdfUrl", () => {
  const blocked: [string, string][] = [
    ["http://example.com/a.pdf", "not_https"],
    ["HTTP://example.com/a.pdf", "not_https"],
    ["javascript:alert(1)", "not_https"],
    ["file:///etc/passwd", "not_https"],
    ["ftp://example.com/a", "not_https"],
    ["https://example.com:8443/a.pdf", "bad_port"],
    ["https://user:pw@example.com/a.pdf", "user_info"],
    ["https://127.0.0.1/a", "ip_literal"],
    ["https://2130706433/a", "ip_literal"],
    ["https://0x7f.0.0.1/a", "ip_literal"],
    ["https://[::1]/a", "ip_literal"],
    ["https://[::ffff:10.0.0.1]/a", "ip_literal"],
    ["https://localhost/a", "bad_host"],
    ["https://intranet/a", "bad_host"],
    ["https://foo.localhost/a", "bad_host"],
    ["https://printer.local/a", "bad_host"],
    ["https://example.com./a", "bad_host"],
    ["", "invalid_url"],
    ["not a url", "invalid_url"],
    ["https://exa\nmple.com/a", "invalid_url"],
    ["https://example.com/" + "a".repeat(2050), "too_long"],
  ];

  it.each(blocked)("blocks %s", (raw, reason) => {
    expect(checkPdfUrl(raw)).toEqual({ ok: false, reason });
  });

  const allowed: [string, string, string][] = [
    [
      "https://EXAMPLE.com/a.pdf?x=1#frag",
      "https://example.com/a.pdf?x=1",
      "example.com",
    ],
    [
      "https://example.com:443/a.pdf",
      "https://example.com/a.pdf",
      "example.com",
    ],
    [
      "https://münchen.example/a",
      "https://xn--mnchen-3ya.example/a",
      "xn--mnchen-3ya.example",
    ],
    ["  https://example.com/a  ", "https://example.com/a", "example.com"],
  ];

  it.each(allowed)("allows %s", (raw, url, host) => {
    expect(checkPdfUrl(raw)).toEqual({ ok: true, url, host });
  });
});
