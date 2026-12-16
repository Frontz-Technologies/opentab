import { describe, it, expect } from "vitest";
import { z } from "zod";
import { scrubText } from "@/lib/logging";

const CASES: [string, string][] = [
  ["send to jane.doe@example.com now", "send to [email] now"],
  [
    "GET https://app.example.com/invoices/42?token=abc failed",
    "GET https://app.example.com failed",
  ],
  ["GET /invoices/x?token=ABC&email=a@b", "GET /invoices/x"],
  ["/x?token=ABC", "/x"],
  ["/x?token=ab)SECRET", "/x"],
  ["see /x?token=A).", "see /x)."],
  ['/x?q=a"SECRET', "/x"],
  ["(GET /x?token=A)", "(GET /x)"],
  ['"/x?token=A".', "[file]."],
  ["see (/x?token=ABC) ok", "see (/x) ok"],
  ["url=/x?token=ABC", "url=/x"],
  ["GET:/x?token=ABC", "GET:/x"],
  ['at "/x?token=ABC"', "at [file]"],
  ["see https://app.example.com/x.", "see https://app.example.com."],
  ["open /share/package/abcDEF123xyz/view", "open /share/package/[token]/view"],
  ["VAT 123456789 bad", "VAT [number] bad"],
  ["card 4111 1111 1111 1111", "card [number]"],
  ["pay GR1601101250000000012300695 today", "pay [iban] today"],
  ["could not read Invoice-Acme.PDF", "could not read [file]"],
  ["failed /tmp/uploads/receipt.jpeg here", "failed [file] here"],
  ["key abcdefghijklmnopqrstuvwxyz0123 used", "key [token] used"],
  ["retry 3 times", "retry 3 times"],
  ["could not read Receipt-Maria.webp", "could not read [file]"],
  ["no file Scan.gif", "no file [file]"],
  ["mail jörg@müller.de failed", "mail [email] failed"],
  [
    "Failed query: select * from t where id = $1\nparams: 42,jane",
    "Failed query: select * from t where id = $1",
  ],
  ["bad insert params: jane,42", "bad insert"],
  [
    "cannot open '/uploads/John Smith tax return.pdf' now",
    "cannot open [file] now",
  ],
  ['cannot open "John Smith tax return.pdf" now', "cannot open [file] now"],
  ["it isn't ready, can't go", "it isn't ready, can't go"],
  ["key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY used", "key [token] used"],
  ["dial postgres://user:pass@db:5432/x now", "dial [url] now"],
  ["dial redis://:s3cret@cache.internal:6379/0.", "dial [url]."],
  ["dial postgres://db:5432/x now", "dial postgres://db:5432 now"],
  ["dial postgres://app:pa/ss@db:5432/x now", "dial [url] now"],
  ["dial postgres://app:hunter2pass@db:5432/x now", "dial [url] now"],
  ["see https://h/p?x=a@secret ok", "see [url] ok"],
  ["see https://u:p@ss@h/x ok", "see [url] ok"],
  ["see https://user:12/ss@host/ ok", "see [url] ok"],
  ["see https://h.example/p?q=1 ok", "see https://h.example ok"],
  ["see https://h:99999/ ok", "see [url] ok"],
  ["connect 203.0.113.7:5432 failed", "connect [ip]:5432 failed"],
  ["from 2001:db8::1 refused", "from [ip] refused"],
  ["from ::1 refused", "from [ip] refused"],
  ["from fe80:: refused", "from [ip] refused"],
  ["full 2001:db8:0:0:0:0:0:1 here", "full [ip] here"],
  ["at 12:30:45 job:abc:def a : b", "at 12:30:45 job:abc:def a : b"],
];

describe("scrubText", () => {
  it("masks an IPv6 address in a URL and keeps the port", () => {
    expect(scrubText("dial http://[2001:db8::1]:8080/x now")).toBe(
      "dial http://[ip]:8080 now",
    );
    expect(scrubText("dial http://[::1]:8080 now")).toBe(
      "dial http://[ip]:8080 now",
    );
  });

  it.each(["dial http://[2001:db8::1]:8080/x now", "dial http://[::1]/p now"])(
    "is idempotent for the IPv6 URL %j",
    (input) => {
      const once = scrubText(input);
      expect(scrubText(once)).toBe(once);
    },
  );

  it.each(CASES)("scrubs %j", (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  it.each(CASES)("is idempotent for %j", (input) => {
    const once = scrubText(input);
    expect(scrubText(once)).toBe(once);
  });

  it("truncates to 200 characters by default", () => {
    const out = scrubText("ab cd ".repeat(100));
    expect(out).toHaveLength(200);
    expect(out.endsWith("…")).toBe(true);
  });

  it("truncates to a custom max", () => {
    expect(scrubText("hello world", 5)).toBe("hell…");
  });

  it("turns a long file name into [file], not [token]", () => {
    expect(scrubText("x".repeat(30) + ".pdf")).toBe("[file]");
  });

  it.each([
    ["a 1 MB string with no spaces", "a".repeat(1_000_000)],
    ["a 1 MB string of repeated path segments", "a/".repeat(500_000)],
    ["a 1 MB string of dots and slashes", "./,;:)".repeat(170_000)],
  ])("scrubs %s fast and within max", (_name, input) => {
    const start = performance.now();
    const out = scrubText(input);
    expect(performance.now() - start).toBeLessThan(50);
    expect(out.length).toBeLessThanOrEqual(200);
  });

  it.each([
    ["email", "jane.doe.longname@example.com"],
    ["token", "abcdefghijklmnopqrstuvwxyz0123456789"],
    ["iban", "GR1601101250000000012300695"],
  ])("never leaks any part of a %s that straddles the cap", (_name, secret) => {
    // Cap is 4 * 100 = 400 characters. The file names shrink to "[file]", so
    // the cut part of the secret would land inside the 100-character output.
    const prefix = `${"f".repeat(60)}.pdf `.repeat(5);
    for (let pad = 0; pad < 90; pad++) {
      const out = scrubText(`${prefix}${" ".repeat(pad)}${secret} end`, 100);
      for (let i = 0; i + 5 <= secret.length; i++) {
        expect(out).not.toContain(secret.slice(i, i + 5));
      }
    }
  });

  it("drops a javascript: URL with an encoded opaque host", () => {
    expect(scrubText("open javascript://%0aalert(1) now")).toBe(
      "open [url]) now",
    );
  });

  it("drops an opaque host that holds a percent-encoded email", () => {
    const result = scrubText("mail x://jane%40example.com now");
    expect(result).toBe("mail [url] now");
    expect(result).not.toContain("jane");
  });

  it.each([
    ["dial postgres://db:5432/x now", "dial postgres://db:5432 now"],
    ["see ftp://files.example.com/a ok", "see ftp://files.example.com ok"],
  ])("keeps a plain host: %s", (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  it("scrubs a 1 MB string of opaque-host URLs fast", () => {
    const input = "x://%0a".repeat(150_000);
    const start = performance.now();
    const result = scrubText(input);
    expect(performance.now() - start).toBeLessThan(50);
    expect(result.length).toBeLessThanOrEqual(200);
  });

  it("turns a whole token with digit runs into one placeholder", () => {
    expect(scrubText("bad tok_CNRYabcdef0123456789abcdef012345 end")).toBe(
      "bad [token] end",
    );
  });

  it("keeps the first useful line of a zod error message", () => {
    const message = new z.ZodError([
      {
        code: "invalid_type",
        expected: "string",
        path: ["orgId"],
        message: "Required",
      },
    ]).message;
    const result = scrubText(message);
    expect(result).not.toBe("[");
    expect(result).toContain("invalid_type");
  });
});
