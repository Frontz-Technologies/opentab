import { describe, it, expect } from "vitest";
import {
  emptyCounts,
  addIgnored,
  addRejected,
  addFailed,
  mergeCounts,
  MAX_REJECTED,
  MAX_FAILED,
} from "../lib/country/providers/gr/integrations/mydata/inbound/counts";

describe("sync counts", () => {
  it("caps the lists but keeps exact totals", () => {
    const c = emptyCounts();
    for (let i = 0; i < 150; i++) addRejected(c, "999", `/p/${i}`);
    for (let i = 0; i < 80; i++) addFailed(c, null, "invalid_record");
    expect(c.rejected).toHaveLength(MAX_REJECTED);
    expect(c.rejectedTotal).toBe(150);
    expect(c.failed).toHaveLength(MAX_FAILED);
    expect(c.failedTotal).toBe(80);
  });

  it("merges sums and ignored reasons without mutating inputs", () => {
    const a = emptyCounts();
    a.created = 2;
    a.wouldCreate = 1;
    addIgnored(a, "type_not_used");
    addIgnored(a, "type_not_used");
    const b = emptyCounts();
    b.created = 1;
    b.beforeStart = 4;
    addIgnored(b, "type_not_used");
    addIgnored(b, "event_not_used");
    addFailed(b, "9990000000000001", "boom");
    const m = mergeCounts(a, b);
    expect(m.created).toBe(3);
    expect(m.beforeStart).toBe(4);
    expect(m.wouldCreate).toBe(1);
    expect(m.ignored.type_not_used).toBe(3);
    expect(m.ignored.event_not_used).toBe(1);
    expect(m.failedTotal).toBe(1);
    expect(a.created).toBe(2);
    expect(a.ignored.type_not_used).toBe(2);
    expect(b.ignored.type_not_used).toBe(1);
  });

  it("does not pollute Object.prototype with a __proto__ reason", () => {
    const c = emptyCounts();
    addIgnored(c, "__proto__");
    const m = mergeCounts(c, emptyCounts());
    expect(m.ignored["__proto__"]).toBe(1);
    expect(({} as Record<string, unknown>)["__proto__"]).toBe(Object.prototype);
    expect(Object.getPrototypeOf(m.ignored)).toBeNull();
  });
});
