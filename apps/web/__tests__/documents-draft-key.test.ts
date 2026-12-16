import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { draftKeyFor } from "@/lib/documents/draft-expense";

const h = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 32);

const row = (over: Partial<Parameters<typeof draftKeyFor>[0]> = {}) => ({
  id: "r1",
  source: "mydata_received",
  sourceUid: "U1" as string | null,
  externalRef: "M1" as string | null,
  ...over,
});

describe("draftKeyFor", () => {
  it("uses the UID when present", () => {
    expect(draftKeyFor(row())).toBe(`src:mydata_received:${h("U1")}`);
  });

  it("falls back to the reference when the UID is null", () => {
    expect(draftKeyFor(row({ sourceUid: null }))).toBe(
      `src:mydata_received:${h("M1")}`,
    );
  });

  it("falls back to the reference when the UID is empty", () => {
    expect(draftKeyFor(row({ sourceUid: "" }))).toBe(
      `src:mydata_received:${h("M1")}`,
    );
  });

  it("gives two rows of one UID the same key", () => {
    expect(draftKeyFor(row({ id: "r1", externalRef: "M1" }))).toBe(
      draftKeyFor(row({ id: "r2", externalRef: "M2" })),
    );
  });

  it("differs by source", () => {
    expect(draftKeyFor(row({ source: "mydata_transmitted" }))).not.toBe(
      draftKeyFor(row()),
    );
  });

  it("hashes the row id for an own key", () => {
    const own = draftKeyFor(row(), { own: true });
    expect(own).toBe(`src:mydata_received:${h("r1")}`);
    expect(own).not.toBe(draftKeyFor(row()));
  });

  it("fits 55 characters for every source", () => {
    for (const source of Object.values(INBOUND_DOCUMENT_SOURCE)) {
      expect(
        draftKeyFor(row({ source, sourceUid: "U".repeat(40) })).length,
      ).toBeLessThanOrEqual(55);
    }
  });

  it("throws without a UID and a reference", () => {
    expect(() =>
      draftKeyFor(row({ sourceUid: null, externalRef: null })),
    ).toThrow("A source record needs a UID or a reference");
  });

  it("hashes the UTF-8 text of a Greek UID", () => {
    expect(draftKeyFor(row({ sourceUid: "ΟΥΙΔ" }))).toBe(
      `src:mydata_received:${h("ΟΥΙΔ")}`,
    );
  });
});
