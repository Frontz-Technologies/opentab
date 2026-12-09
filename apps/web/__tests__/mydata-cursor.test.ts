import { describe, it, expect } from "vitest";
import {
  parseMark,
  compareMark,
  maxMark,
  isValidMark,
} from "../lib/country/providers/gr/integrations/mydata/inbound/cursor-marks";
import {
  accountKeyFor,
  cursorForIdentity,
  cursorSchema,
  dropContinuation,
  emptyCursor,
  isValidStartDate,
  parseCursor,
  usableContinuation,
  withStartDate,
} from "../lib/country/providers/gr/integrations/mydata/inbound/cursor";
import {
  catchUpFromStart,
  isExhausted,
  nextCursorAfterPage,
  noteReplay,
  recordAttempt,
  restartFromGivenUp,
} from "../lib/country/providers/gr/integrations/mydata/inbound/cursor-advance";

const BIG = "9990000000000001";
const BIGGER = "9990000000000002";
const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const base = () => emptyCursor("2026-01-01", "production", "acct");
const token = { nextPartitionKey: "p1", nextRowKey: "r1" };

describe("MARK helpers (AC-3)", () => {
  it("orders MARKs above 2^53 that a float cannot tell apart", () => {
    const floor = "9990000000000000";
    expect(Number(BIG)).toBe(Number(floor));
    expect(compareMark(floor, BIG)).toBe(-1);
    expect(compareMark(BIGGER, BIG)).toBe(1);
    expect(maxMark([BIG, "5", BIGGER, floor])).toBe(BIGGER);
  });

  it("compares by value, not by string length or order", () => {
    expect(compareMark("99", "100")).toBe(-1);
    expect(compareMark("007", "7")).toBe(0);
    expect(maxMark([])).toBeNull();
    expect(maxMark(["007", "9"])).toBe("9");
  });

  it("rejects non-numbers and values above 2^63-1", () => {
    for (const bad of ["", "abc", "-1", "1e3", "1.5", "9223372036854775808"]) {
      expect(() => parseMark(bad)).toThrow();
      expect(isValidMark(bad)).toBe(false);
    }
    expect(parseMark("9223372036854775807")).toBe(
      BigInt("9223372036854775807"),
    );
    expect(isValidMark(12)).toBe(false);
  });

  it("round-trips through the stored cursor JSON as strings", () => {
    const c = { ...base(), baselineMark: BIG, maxMarkSeen: BIGGER };
    const back = parseCursor(JSON.parse(JSON.stringify(c)));
    expect(back?.baselineMark).toBe(BIG);
    expect(back?.maxMarkSeen).toBe(BIGGER);
    expect(cursorSchema.safeParse({ ...c, baselineMark: 5 }).success).toBe(
      false,
    );
  });
});

describe("baseline and chains (AC-5)", () => {
  it("keeps the baseline while a continuation exists and saves the token", () => {
    const r = nextCursorAfterPage(base(), {
      continuation: token,
      marks: ["10", BIGGER, "20"],
      partial: false,
      nowMs: NOW,
    });
    expect(r.chainEnded).toBe(false);
    expect(r.cursor.baselineMark).toBe("0");
    expect(r.cursor.maxMarkSeen).toBe(BIGGER);
    expect(r.cursor.continuation).toMatchObject(token);
    expect(r.cursor.rev).toBe(1);
  });

  it("moves the baseline to the largest MARK only when the chain ends", () => {
    const mid = nextCursorAfterPage(base(), {
      continuation: token,
      marks: [BIGGER, "3"],
      partial: false,
      nowMs: NOW,
    }).cursor;
    const end = nextCursorAfterPage(mid, {
      continuation: null,
      marks: ["7", BIG],
      partial: false,
      nowMs: NOW,
    });
    expect(end.chainEnded).toBe(true);
    expect(end.cursor.baselineMark).toBe(BIGGER);
    expect(end.cursor.continuation).toBeNull();
    expect(end.cursor.rev).toBe(2);
  });

  it("does not assume order: the last record can be the smallest", () => {
    const end = nextCursorAfterPage(base(), {
      continuation: null,
      marks: ["50", "10"],
      partial: false,
      nowMs: NOW,
    });
    expect(end.cursor.baselineMark).toBe("50");
  });

  it("a record without a MARK keeps the baseline for the whole chain", () => {
    const mid = nextCursorAfterPage(base(), {
      continuation: token,
      marks: ["10"],
      partial: true,
      nowMs: NOW,
    }).cursor;
    expect(mid.partial).toBe(true);
    const end = nextCursorAfterPage(mid, {
      continuation: null,
      marks: ["20"],
      partial: false,
      nowMs: NOW,
    });
    expect(end.partialChain).toBe(true);
    expect(end.cursor.baselineMark).toBe("0");
    expect(end.cursor.partial).toBe(false);
  });

  it("drops a token older than 24 h and keeps a fresh one", () => {
    const saved = nextCursorAfterPage(base(), {
      continuation: token,
      marks: [],
      partial: false,
      nowMs: NOW,
    }).cursor;
    expect(usableContinuation(saved, NOW + 23 * 3600_000)).toEqual(token);
    expect(usableContinuation(saved, NOW + 25 * 3600_000)).toBeNull();
    const restarted = dropContinuation({ ...saved, baselineMark: "42" });
    expect(restarted.continuation).toBeNull();
    expect(restarted.baselineMark).toBe("42");
  });
});

describe("environment and account (AC-11)", () => {
  const id = {
    startDate: "2026-01-01",
    environment: "production" as const,
    accountKey: accountKeyFor("user-1", "production"),
  };

  it("derives different keys per user id and environment", () => {
    expect(accountKeyFor("user-1", "sandbox")).not.toBe(
      accountKeyFor("user-1", "production"),
    );
    expect(accountKeyFor("user-1", "production")).not.toBe(
      accountKeyFor("user-2", "production"),
    );
  });

  it("resets a sandbox cursor when the credential is production", () => {
    const sandbox = {
      ...emptyCursor(
        "2026-01-01",
        "sandbox",
        accountKeyFor("user-1", "sandbox"),
      ),
      baselineMark: BIG,
      rev: 7,
      continuation: { ...token, savedAt: new Date(NOW).toISOString() },
    };
    const r = cursorForIdentity(sandbox, id);
    expect(r.reset).toBe(true);
    expect(r.cursor.baselineMark).toBe("0");
    expect(r.cursor.continuation).toBeNull();
    expect(r.cursor.environment).toBe("production");
    expect(r.cursor.rev).toBe(7);
  });

  it("resets for another user id, keeps a matching cursor, tolerates garbage", () => {
    const mine = {
      ...emptyCursor("2026-01-01", "production", id.accountKey),
      baselineMark: "9",
    };
    expect(cursorForIdentity(mine, id)).toEqual({ cursor: mine, reset: false });
    const other = cursorForIdentity(mine, {
      ...id,
      accountKey: accountKeyFor("user-2", "production"),
    });
    expect(other.reset).toBe(true);
    expect(other.cursor.baselineMark).toBe("0");
    expect(cursorForIdentity("garbage", id).reset).toBe(true);
    expect(cursorForIdentity(null, id).cursor.rev).toBe(0);
  });
});

describe("start date (AC-4)", () => {
  it("moving earlier rescans, moving later only changes the filter", () => {
    const c = { ...base(), baselineMark: BIG, maxMarkSeen: BIG };
    const later = withStartDate(c, "2026-03-01");
    expect(later.baselineMark).toBe(BIG);
    expect(later.startDate).toBe("2026-03-01");
    const earlier = withStartDate(c, "2025-06-01");
    expect(earlier.baselineMark).toBe("0");
    expect(earlier.continuation).toBeNull();
    expect(withStartDate(c, c.startDate)).toBe(c);
  });

  it("accepts real dates from 2021-01-01 up to today only", () => {
    const today = "2026-06-01";
    expect(isValidStartDate("2026-06-01", today)).toBe(true);
    expect(isValidStartDate("2021-01-01", today)).toBe(true);
    expect(isValidStartDate("2020-12-31", today)).toBe(false);
    expect(isValidStartDate("2026-06-02", today)).toBe(false);
    expect(isValidStartDate("2026-02-30", today)).toBe(false);
    expect(isValidStartDate("2026-2-3", today)).toBe(false);
  });
});

describe("attempt counters (AC-9)", () => {
  it("is exhausted after five failures and caps the entries at 200", () => {
    let c = base();
    for (let i = 0; i < 4; i++) c = recordAttempt(c, BIG);
    expect(isExhausted(c, BIG)).toBe(false);
    c = recordAttempt(c, BIG);
    expect(isExhausted(c, BIG)).toBe(true);
    for (let i = 1; i <= 250; i++) c = recordAttempt(c, String(1000 + i));
    expect(Object.keys(c.attempts).length).toBeLessThanOrEqual(200);
  });

  it("a full map leaves a new MARK uncounted and evicts nothing", () => {
    let c = base();
    for (let i = 1; i <= 200; i++) c = recordAttempt(c, String(1000 + i));
    const full = recordAttempt(c, "5000");
    expect(full).toBe(c);
    expect(isExhausted(full, "5000")).toBe(false);
    // A MARK already in the map still counts up.
    expect(recordAttempt(c, "1001").attempts["1001"]).toBe(2);
  });
});

describe("restartFromGivenUp", () => {
  const given = (attempts: Record<string, number>, baselineMark: string) => ({
    ...base(),
    baselineMark,
    maxMarkSeen: baselineMark,
    attempts,
    continuation: { ...token, savedAt: "2026-06-01T00:00:00.000Z" },
  });

  it("moves the baseline just below the smallest given-up MARK, with BigInt compare", () => {
    const c = restartFromGivenUp(
      given(
        { [BIGGER]: 5, [BIG]: 5, "9990000000000009": 2 },
        "9990000000000100",
      ),
    );
    expect(c.baselineMark).toBe("9990000000000000");
    expect(c.attempts).toEqual({});
    expect(c.continuation).toBeNull();
  });

  it("only clears the counters when nothing gave up or the baseline is already lower", () => {
    const none = restartFromGivenUp(given({ "50": 2 }, "100"));
    expect(none.baselineMark).toBe("100");
    expect(none.continuation).not.toBeNull();
    expect(none.attempts).toEqual({});
    const lower = restartFromGivenUp(given({ "500": 5 }, "100"));
    expect(lower.baselineMark).toBe("100");
  });

  it("goes down to zero for MARK 1", () => {
    expect(restartFromGivenUp(given({ "1": 5 }, "100")).baselineMark).toBe("0");
  });
});

describe("replayFrom", () => {
  it("parses a cursor saved before the field existed, with the key absent", () => {
    const { replayFrom: _unused, ...legacy } = base();
    const parsed = parseCursor(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed!.replayFrom).toBeUndefined();
    expect("replayFrom" in parsed!).toBe(false);
  });

  it("is null on a new cursor, cleared when the start date moves earlier, kept when it moves later", () => {
    expect(base().replayFrom).toBeNull();
    const c = { ...base(), replayFrom: "7", baselineMark: "50" };
    expect(withStartDate(c, "2025-01-01").replayFrom).toBeNull();
    expect(withStartDate(c, "2026-02-01").replayFrom).toBe("7");
  });

  it("keeps the smallest MARK that could not be read", () => {
    const a = noteReplay(base(), BIGGER);
    expect(a.replayFrom).toBe(BIGGER);
    expect(noteReplay(a, BIG).replayFrom).toBe(BIG);
    expect(noteReplay(noteReplay(a, BIG), BIGGER).replayFrom).toBe(BIG);
  });

  it("the catch-up starts at MARK 0 and its first page save carries replayFrom: null", () => {
    const { replayFrom: _unused, ...legacy } = base();
    const stored = parseCursor({ ...legacy, baselineMark: "50" })!;
    const c = catchUpFromStart(stored);
    expect(c.baselineMark).toBe("0");
    expect(c.continuation).toBeNull();
    expect(c.replayFrom).toBeNull();
    // Carried through the page save, so it is not repeated.
    const next = nextCursorAfterPage(c, {
      continuation: null,
      marks: ["60"],
      partial: false,
      nowMs: NOW,
    });
    expect(next.cursor.replayFrom).toBeNull();
    expect(next.cursor.baselineMark).toBe("60");
  });

  it("Sync now goes below replayFrom and clears it", () => {
    const c = { ...base(), baselineMark: "90", replayFrom: "40" };
    const r = restartFromGivenUp(c);
    expect(r.baselineMark).toBe("39");
    expect(r.replayFrom).toBeNull();
    expect(r.continuation).toBeNull();
  });

  it("Sync now goes below the smaller of a given-up MARK and replayFrom", () => {
    const gaveUp = { "30": 5 };
    const a = {
      ...base(),
      baselineMark: "90",
      replayFrom: "40",
      attempts: gaveUp,
    };
    expect(restartFromGivenUp(a).baselineMark).toBe("29");
    const b = {
      ...base(),
      baselineMark: "90",
      replayFrom: "20",
      attempts: gaveUp,
    };
    expect(restartFromGivenUp(b).baselineMark).toBe("19");
  });

  it("Sync now with a replay point above the baseline leaves the baseline", () => {
    const c = { ...base(), baselineMark: "10", replayFrom: "40" };
    const r = restartFromGivenUp({
      ...c,
      continuation: { ...token, savedAt: new Date(NOW).toISOString() },
    });
    expect(r.baselineMark).toBe("10");
    // The chain still has to reach the record, so the point stays.
    expect(r.replayFrom).toBe("40");
    expect(r.continuation).not.toBeNull();
  });
});
