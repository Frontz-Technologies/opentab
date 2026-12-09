import { describe, it, expect } from "vitest";
import { parseCursor, decideCursor } from "@/lib/mailbox/cursor";

describe("parseCursor", () => {
  it("round-trips a cursor without a failed message", () => {
    const input = { folder: "INBOX", uidValidity: "5", lastUid: 42 };
    expect(parseCursor(input)).toEqual(input);
  });

  it("round-trips a cursor with a failed message", () => {
    const input = {
      folder: "INBOX",
      uidValidity: "5",
      lastUid: 42,
      failedUid: 44,
      failCount: 2,
    };
    expect(parseCursor(input)).toEqual(input);
  });

  it("round-trips an open backlog and rejects a cursor with a malformed one", () => {
    const base = { folder: "INBOX", uidValidity: "5", lastUid: 4 };
    const backlog = { upTo: 40, since: "2026-01-01T00:00:00.000Z" };
    expect(parseCursor({ ...base, backlog })).toEqual({ ...base, backlog });
    expect(
      parseCursor({ ...base, backlog: { upTo: -1, since: "x" } }),
    ).toBeNull();
    expect(
      parseCursor({ ...base, backlog: { upTo: 4, since: "not a date" } }),
    ).toBeNull();
  });

  it.each([
    ["null", null],
    ["a string", "hello"],
    ["an array", [1, 2]],
    ["an empty object", {}],
    ["a negative lastUid", { folder: "INBOX", uidValidity: "5", lastUid: -1 }],
    [
      "a fractional lastUid",
      { folder: "INBOX", uidValidity: "5", lastUid: 1.5 },
    ],
    ["a numeric uidValidity", { folder: "INBOX", uidValidity: 5, lastUid: 1 }],
    [
      "a non-decimal uidValidity",
      { folder: "INBOX", uidValidity: "abc", lastUid: 1 },
    ],
    ["a missing folder", { uidValidity: "5", lastUid: 1 }],
  ])("treats %s as no cursor", (_name, json) => {
    expect(parseCursor(json)).toBeNull();
  });

  it("drops a failed uid that has no count", () => {
    expect(
      parseCursor({
        folder: "INBOX",
        uidValidity: "5",
        lastUid: 1,
        failedUid: 2,
      }),
    ).toEqual({ folder: "INBOX", uidValidity: "5", lastUid: 1 });
  });
});

describe("decideCursor", () => {
  const now = new Date("2026-03-15T12:00:00.000Z");
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const stored = { folder: "INBOX", uidValidity: "5", lastUid: 42 };

  it("starts with the age window when there is no cursor", () => {
    expect(
      decideCursor(
        null,
        { uidValidity: BigInt(5), uidNext: 10 },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "first_run", since, reset: false });
  });

  it("resumes after lastUid when there is new mail", () => {
    expect(
      decideCursor(
        stored,
        { uidValidity: BigInt(5), uidNext: 45 },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "resume", fromUid: 43 });
  });

  it("is idle when nothing is newer than lastUid", () => {
    expect(
      decideCursor(
        stored,
        { uidValidity: BigInt(5), uidNext: 43 },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "idle" });
  });

  it("resets when uidValidity changed", () => {
    expect(
      decideCursor(
        stored,
        { uidValidity: BigInt(7), uidNext: 10 },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "first_run", since, reset: true });
  });

  it("resets when the folder changed", () => {
    expect(
      decideCursor(
        stored,
        { uidValidity: BigInt(5), uidNext: 99 },
        "Invoices",
        now,
        30,
      ),
    ).toEqual({ mode: "first_run", since, reset: true });
  });

  it("resumes when the server reports no uidNext", () => {
    expect(
      decideCursor(
        stored,
        { uidValidity: BigInt(5), uidNext: undefined },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "resume", fromUid: 43 });
  });

  it("compares a uidValidity beyond the safe integer range exactly", () => {
    const big = {
      folder: "INBOX",
      uidValidity: "9007199254740993",
      lastUid: 1,
    };
    expect(
      decideCursor(
        big,
        { uidValidity: BigInt("9007199254740993"), uidNext: 5 },
        "INBOX",
        now,
        30,
      ),
    ).toEqual({ mode: "resume", fromUid: 2 });
    expect(
      decideCursor(
        big,
        { uidValidity: BigInt("9007199254740992"), uidNext: 5 },
        "INBOX",
        now,
        30,
      ),
    ).toMatchObject({ mode: "first_run", reset: true });
  });
});
