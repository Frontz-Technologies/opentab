import { describe, it, expect } from "vitest";
import { INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
import { readStateOf } from "@/lib/documents/read-state";

const NOW = new Date("2026-06-01T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

const row = (
  state: string | undefined,
  o: Partial<Parameters<typeof readStateOf>[0]> = {},
) => ({
  status: INBOUND_DOCUMENT_STATUS.UNMATCHED as number,
  amount: null as string | null,
  rawPayloadJson: (state ? { read: { state } } : null) as unknown,
  fetchedAt: minutesAgo(10) as Date | null,
  ...o,
});

describe("readStateOf", () => {
  it.each([
    ["pending", "reading"],
    [undefined, "reading"],
    ["weird", "reading"],
    ["no_ai", "waiting_ai"],
    ["stopped", "stopped"],
    ["failed", "unreadable"],
    ["incomplete", "unreadable"],
    ["done", null],
  ])("state %s shows as %s", (state, expected) => {
    expect(readStateOf(row(state), NOW)).toBe(expected);
  });

  it("takes a pending row for lost after an hour", () => {
    expect(
      readStateOf(row("pending", { fetchedAt: minutesAgo(59) }), NOW),
    ).toBe("reading");
    expect(
      readStateOf(row("pending", { fetchedAt: minutesAgo(60) }), NOW),
    ).toBe("unreadable");
    expect(readStateOf(row("pending", { fetchedAt: null }), NOW)).toBe(
      "unreadable",
    );
  });

  it("treats a payload of the wrong shape as pending", () => {
    for (const rawPayloadJson of ["text", [1, 2], { read: "x" }, 7]) {
      expect(readStateOf(row("pending", { rawPayloadJson }), NOW)).toBe(
        "reading",
      );
    }
  });

  it("needs nothing for a row with an amount, or one that is not open", () => {
    expect(readStateOf(row("pending", { amount: "10.00" }), NOW)).toBeNull();
    for (const status of [
      INBOUND_DOCUMENT_STATUS.IGNORED,
      INBOUND_DOCUMENT_STATUS.MATCHED,
    ]) {
      expect(readStateOf(row("pending", { status }), NOW)).toBeNull();
    }
  });
});
