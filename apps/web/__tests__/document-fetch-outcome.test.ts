import { describe, it, expect } from "vitest";
import { classifyOutcome } from "@/lib/document-fetch";

const H = 60 * 60 * 1000;

describe("classifyOutcome", () => {
  it("ends terminal outcomes at once", () => {
    expect(
      classifyOutcome({ kind: "blocked", reason: "not_https" }, 1),
    ).toEqual({ state: "blocked", reason: "not_https" });
    expect(classifyOutcome({ kind: "too_large" }, 1)).toMatchObject({
      state: "unavailable",
      reason: "too_large",
    });
    expect(classifyOutcome({ kind: "not_a_pdf" }, 1)).toMatchObject({
      state: "unavailable",
    });
    for (const status of [401, 403]) {
      expect(classifyOutcome({ kind: "http", status }, 1)).toEqual({
        state: "unavailable",
        reason: "login_required",
      });
    }
    expect(classifyOutcome({ kind: "login_required" }, 1)).toEqual({
      state: "unavailable",
      reason: "login_required",
    });
    expect(classifyOutcome({ kind: "ambiguous_links" }, 1)).toEqual({
      state: "unavailable",
      reason: "ambiguous_links",
    });
    expect(classifyOutcome({ kind: "http", status: 400 }, 1)).toMatchObject({
      state: "unavailable",
    });
  });

  it("gives not-there-yet outcomes two tries, a day apart", () => {
    for (const out of [
      { kind: "http", status: 404 },
      { kind: "http", status: 410 },
      { kind: "html", body: Buffer.alloc(0), url: "https://a.example/" },
    ] as const) {
      expect(classifyOutcome(out, 1)).toMatchObject({
        state: "pending",
        delayMs: 24 * H,
      });
      expect(classifyOutcome(out, 2)).toMatchObject({ state: "unavailable" });
    }
  });

  it("retries transient trouble at 1, 6, 24 and 72 hours, then fails", () => {
    const out = { kind: "transient", reason: "timeout" } as const;
    expect([1, 2, 3, 4].map((n) => classifyOutcome(out, n))).toEqual(
      [1, 6, 24, 72].map((h) => ({
        state: "pending",
        reason: "timeout",
        delayMs: h * H,
      })),
    );
    expect(classifyOutcome(out, 5)).toEqual({
      state: "failed",
      reason: "timeout",
    });
    expect(classifyOutcome({ kind: "http", status: 503 }, 5)).toMatchObject({
      state: "failed",
    });
  });

  it("honours Retry-After when it is longer, up to what the caller capped", () => {
    expect(
      classifyOutcome({ kind: "http", status: 429, retryAfterSec: 7200 }, 1),
    ).toMatchObject({ state: "pending", delayMs: 2 * H });
    expect(
      classifyOutcome({ kind: "http", status: 429, retryAfterSec: 5 }, 1),
    ).toMatchObject({ delayMs: H });
  });
});
