import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildShareEmail,
  hashShareToken,
  isWellFormedToken,
  pickShareLocale,
  signShareCookie,
  verifyShareCookie,
} from "@/lib/accountant-package";
import {
  generateSharePassword,
  generateShareToken,
} from "@/lib/accountant-package/share-secrets";
import {
  buildShareLink,
  isPrivateHost,
} from "@/lib/accountant-package/share-url";
import { beforeSend } from "@/lib/sentry/before-send";
import { scrubShareUrl } from "@/lib/sentry/scrub-share-url";
import type { ErrorEvent } from "@sentry/nextjs";

describe("share secrets", () => {
  it("makes a 43 character base64url token, unique each time", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateShareToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(isWellFormedToken(token)).toBe(true);
    }
  });

  it("hashes a token to 64 hex characters, stable", () => {
    const hash = hashShareToken("A".repeat(43));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashShareToken("A".repeat(43))).toBe(hash);
    expect(hashShareToken("B".repeat(43))).not.toBe(hash);
  });

  it("makes a grouped password of 16 characters without look-alikes", () => {
    for (let i = 0; i < 200; i++) {
      const password = generateSharePassword();
      expect(password).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
      expect(password).not.toMatch(/[ILO01]/);
    }
  });

  it("makes unique passwords that use the whole 31 character set", () => {
    const passwords = Array.from({ length: 400 }, generateSharePassword);
    expect(new Set(passwords).size).toBe(400);
    const used = new Set(passwords.join("").replaceAll("-", ""));
    expect(used.size).toBe(31);
  });

  it.each(["", "short", "A".repeat(42), "A".repeat(44), `${"A".repeat(42)}.`])(
    "rejects the malformed token %j",
    (value) => {
      expect(isWellFormedToken(value)).toBe(false);
    },
  );
});

describe("share cookie", () => {
  const hash = hashShareToken("A".repeat(43));
  const otherHash = hashShareToken("B".repeat(43));
  let original: string | undefined;

  beforeEach(() => {
    original = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
  });
  afterEach(() => {
    process.env.BETTER_AUTH_SECRET = original;
  });

  it("accepts its own cookie for the same link", () => {
    const cookie = signShareCookie({ tokenHash: hash, ttlMs: 300_000 }, 1000);
    expect(verifyShareCookie(cookie, hash, 2000)).toBe(true);
  });

  it("rejects a cookie after it expires", () => {
    const cookie = signShareCookie({ tokenHash: hash, ttlMs: 300_000 }, 1000);
    expect(verifyShareCookie(cookie, hash, 1000 + 300_000)).toBe(false);
  });

  it("rejects a cookie used on another link", () => {
    const cookie = signShareCookie({ tokenHash: hash, ttlMs: 300_000 }, 1000);
    expect(verifyShareCookie(cookie, otherHash, 2000)).toBe(false);
  });

  it("rejects a tampered payload and a tampered signature", () => {
    const cookie = signShareCookie({ tokenHash: hash, ttlMs: 300_000 }, 1000);
    const [payload, signature] = cookie.split(".");
    const forged = Buffer.from(
      JSON.stringify({ h: hash, exp: 9_999_999_999_999 }),
    ).toString("base64url");
    expect(verifyShareCookie(`${forged}.${signature}`, hash, 2000)).toBe(false);
    expect(verifyShareCookie(`${payload}.${"x".repeat(43)}`, hash, 2000)).toBe(
      false,
    );
  });

  it.each([undefined, "", "abc", "a.b.c", "!!!.???"])(
    "rejects the junk value %j",
    (value) => {
      expect(verifyShareCookie(value, hash, 2000)).toBe(false);
    },
  );

  it("rejects a cookie signed with another secret", () => {
    const cookie = signShareCookie({ tokenHash: hash, ttlMs: 300_000 }, 1000);
    process.env.BETTER_AUTH_SECRET = "a-completely-different-secret-value";
    expect(verifyShareCookie(cookie, hash, 2000)).toBe(false);
  });

  it("throws without a secret instead of signing with an empty key", () => {
    delete process.env.BETTER_AUTH_SECRET;
    expect(() => signShareCookie({ tokenHash: hash, ttlMs: 1 })).toThrow();
  });
});

describe("share email", () => {
  const base = {
    period: "2026-03",
    link: "https://app.example.test/share/package/abc",
    expiresAt: new Date("2026-04-10T10:00:00Z"),
  };

  it("strips CR and LF from the subject", async () => {
    const mail = await buildShareEmail({
      ...base,
      company: "Acme\r\nBcc: evil@example.test",
      locale: "en",
    });
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("escapes the company name in the HTML", async () => {
    const mail = await buildShareEmail({
      ...base,
      company: `<script>alert("x")</script>`,
      locale: "en",
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });

  it("holds the link and no password, in Greek too", async () => {
    const mail = await buildShareEmail({
      ...base,
      company: "Δοκιμή ΕΠΕ",
      locale: "el",
    });
    expect(mail.text).toContain(base.link);
    expect(mail.html).toContain(base.link);
    expect(mail.subject).toContain("Δοκιμή ΕΠΕ");
    expect(mail.text).toContain("2026-04-10");
  });

  it("caps a very long company name in the subject", async () => {
    const mail = await buildShareEmail({
      ...base,
      company: "X".repeat(500),
      locale: "es",
    });
    expect(mail.subject.length).toBeLessThan(160);
  });
});

describe("share language", () => {
  it.each([
    [null, "en"],
    ["", "en"],
    ["el-GR,el;q=0.9,en;q=0.8", "el"],
    ["fr-FR,fr;q=0.9,es;q=0.5", "es"],
    ["de,fr", "en"],
    ["en;q=0.2,el;q=0.8", "el"],
    ["el;q=0", "en"],
    ["xx;q=abc,es", "es"],
  ])("picks from %j", (header, expected) => {
    expect(pickShareLocale(header)).toBe(expected);
  });
});

describe("share link URL", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("builds from the configured app URL only", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test/");
    expect(buildShareLink("T")).toBe(
      "https://app.example.test/share/package/T",
    );
  });

  it("returns null without an app URL or with a non-http one", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(buildShareLink("T")).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "javascript:alert(1)");
    expect(buildShareLink("T")).toBeNull();
  });

  it.each([
    ["http://localhost:3000", true],
    ["http://127.0.0.1", true],
    ["http://192.168.1.20", true],
    ["http://10.0.0.5", true],
    ["http://172.20.0.1", true],
    ["http://nas.local", true],
    ["https://app.example.test", false],
    ["https://172.32.0.1", false],
  ])("flags %s as private: %s", (url, expected) => {
    expect(isPrivateHost(url)).toBe(expected);
  });
});

describe("sentry share scrubbing", () => {
  const token = "A".repeat(43);

  it.each([
    [
      `https://x.test/share/package/${token}/download?a=1`,
      `https://x.test/share/package/[token]/download?a=1`,
    ],
    [`/share/package/${token}`, "/share/package/[token]"],
    ["/dashboard", "/dashboard"],
  ])("scrubs %s", (input, expected) => {
    expect(scrubShareUrl(input)).toBe(expected);
  });

  it("removes the token from request, transaction and breadcrumbs", () => {
    const event = {
      request: { url: `https://x.test/share/package/${token}/unlock` },
      transaction: `POST /share/package/${token}/unlock`,
      breadcrumbs: [
        {
          data: { url: `/share/package/${token}` },
          message: `GET /share/package/${token}`,
        },
      ],
    } as unknown as ErrorEvent;
    const out = beforeSend(event, {})!;
    expect(JSON.stringify(out)).not.toContain(token);
    expect(out.request?.url).toContain("[token]");
  });

  it("drops the body, cookies and cookie header of a share request only", () => {
    const share = {
      request: {
        url: `https://x.test/share/package/${token}/unlock`,
        data: "password=ABCD",
        cookies: { ap_share: "x" },
        headers: { cookie: "ap_share=x", accept: "*/*" },
      },
    } as unknown as ErrorEvent;
    const other = {
      request: { url: "https://x.test/invoices", data: "a=1" },
    } as unknown as ErrorEvent;
    const out = beforeSend(share, {})!;
    expect(out.request?.data).toBeUndefined();
    expect(out.request?.cookies).toBeUndefined();
    expect(out.request?.headers).toEqual({ accept: "*/*" });
    expect(beforeSend(other, {})!.request?.data).toBe("a=1");
  });
});
