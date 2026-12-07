import { describe, it, expect } from "vitest";
import {
  emptyCounts,
  mergeCounts,
  pushRecentSkipped,
  type SkippedItem,
} from "@/lib/mailbox/tally";

const item = (name: string): SkippedItem => ({
  reason: "r",
  name,
  date: null,
});

describe("pushRecentSkipped", () => {
  it("returns a new array and leaves the input alone", () => {
    const ring: SkippedItem[] = [item("a")];
    const next = pushRecentSkipped(ring, item("b"));
    expect(next.map((i) => i.name)).toEqual(["a", "b"]);
    expect(ring).toHaveLength(1);
  });

  it("keeps the newest 20 by default and a custom max", () => {
    let ring: SkippedItem[] = [];
    for (let i = 0; i < 25; i++) ring = pushRecentSkipped(ring, item(`m${i}`));
    expect(ring).toHaveLength(20);
    expect(ring[0].name).toBe("m5");
    expect(ring[19].name).toBe("m24");
    expect(pushRecentSkipped(ring, item("z"), 3).map((i) => i.name)).toEqual([
      "m23",
      "m24",
      "z",
    ]);
  });

  it("cleans the name and cuts it to 80 characters", () => {
    const [bidi] = pushRecentSkipped([], item("he​llo\u0000wor‮ld"));
    expect(bidi.name).toBe("helloworld");
    const [long] = pushRecentSkipped([], item("a".repeat(100)));
    expect(long.name).toHaveLength(80);
  });
});

describe("mergeCounts", () => {
  it("starts from zero", () => {
    expect(emptyCounts()).toEqual({
      processed: 0,
      skipped: 0,
      reset: false,
      messages: 0,
      received: 0,
      known: 0,
      skippedByReason: {},
      recentSkipped: [],
    });
    expect(mergeCounts({ received: 2 }, {})).toEqual({
      ...emptyCounts(),
      received: 2,
    });
  });

  it("sums numbers and reasons, and ors the reset flag", () => {
    const sum = mergeCounts(
      { processed: 1, known: 5, skippedByReason: { dup: 2, size: 1 } },
      { processed: 10, known: 50, reset: true, skippedByReason: { dup: 3 } },
    );
    expect(sum).toMatchObject({
      processed: 11,
      known: 55,
      reset: true,
      skippedByReason: { dup: 5, size: 1 },
    });
  });

  it("concatenates recent items, a then b, newest 20, inputs untouched", () => {
    const many = (n: number, p: string) =>
      Array.from({ length: n }, (_, i) => item(`${p}${i}`));
    const a = { recentSkipped: many(15, "a") };
    const b = { recentSkipped: many(10, "b") };
    const merged = mergeCounts(a, b).recentSkipped.map((i) => i.name);
    expect(merged).toHaveLength(20);
    expect(merged[0]).toBe("a5");
    expect(merged[19]).toBe("b9");
    expect(a.recentSkipped).toHaveLength(15);
  });

  const gone = (uid: number, date: string): SkippedItem => ({
    reason: "handler_failed",
    name: "",
    date,
    uid,
  });

  it("keeps given-up mails from both sides, one entry per uid", () => {
    const merged = mergeCounts(
      { givenUp: [gone(1, "2026-11-01"), gone(2, "2026-11-02")] },
      { givenUp: [gone(1, "2026-11-09")] },
    );
    expect(merged.givenUp).toEqual([
      gone(2, "2026-11-02"),
      gone(1, "2026-11-09"),
    ]);
  });

  it("carries the pause reason and adds neither field when unset", () => {
    expect(mergeCounts({}, {})).not.toHaveProperty("givenUp");
    expect(mergeCounts({}, {})).not.toHaveProperty("pausedBy");
    expect(mergeCounts({ pausedBy: "day_limit" }, {}).pausedBy).toBe(
      "day_limit",
    );
  });
});
