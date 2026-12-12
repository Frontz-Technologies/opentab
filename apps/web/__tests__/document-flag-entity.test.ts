import { describe, it, expect } from "vitest";
import {
  documentFilterSchema,
  inboxFilterSchema,
  flagIdSchema,
  markNoVatSchema,
  sourceRecordIdSchema,
} from "@/lib/entities/document-flag";

const UUID = "123e4567-e89b-42d3-a456-426614174000";

describe("id schemas", () => {
  it("accept a uuid and reject anything else", () => {
    expect(flagIdSchema.safeParse({ flagId: UUID }).success).toBe(true);
    expect(flagIdSchema.safeParse({ flagId: "nope" }).success).toBe(false);
    expect(markNoVatSchema.safeParse({ expenseId: UUID }).success).toBe(true);
    expect(markNoVatSchema.safeParse({ expenseId: "" }).success).toBe(false);
    expect(
      sourceRecordIdSchema.safeParse({ inboundDocumentId: UUID }).success,
    ).toBe(true);
    expect(
      sourceRecordIdSchema.safeParse({ inboundDocumentId: "123" }).success,
    ).toBe(false);
  });
});

describe("documentFilterSchema", () => {
  it("gives defaults for empty input", () => {
    expect(documentFilterSchema.parse({})).toEqual({
      tab: "all",
      page: 1,
      direction: undefined,
      from: undefined,
      to: undefined,
    });
  });

  it("keeps valid values and drops invalid ones", () => {
    const parse = (v: Record<string, unknown>) => documentFilterSchema.parse(v);
    expect(parse({ tab: "todo" }).tab).toBe("todo");
    expect(parse({ tab: "bogus" }).tab).toBe("all");
    expect(parse({ direction: "issued" }).direction).toBe("issued");
    expect(parse({ direction: "sideways" }).direction).toBeUndefined();
    expect(parse({ from: "2026-01-31" }).from).toBe("2026-01-31");
    expect(parse({ from: "2026-02-30" }).from).toBeUndefined();
    expect(parse({ to: "x" }).to).toBeUndefined();
  });

  it("accepts dates only from 1900 to 2100", () => {
    const from = (v: string) => documentFilterSchema.parse({ from: v }).from;
    expect(from("1900-01-01")).toBe("1900-01-01");
    expect(from("2100-12-31")).toBe("2100-12-31");
    expect(from("0000-01-01")).toBeUndefined();
    expect(from("1899-12-31")).toBeUndefined();
    expect(from("2101-01-01")).toBeUndefined();
    expect(from("9999-12-31")).toBeUndefined();
    expect(from("2026-02-30")).toBeUndefined();
    expect(documentFilterSchema.parse({ to: "0000-01-01" }).to).toBeUndefined();
  });

  it("falls back to page 1 for anything but a positive whole number", () => {
    const page = (v: unknown) => documentFilterSchema.parse({ page: v }).page;
    expect(page("3")).toBe(3);
    expect(page("0")).toBe(1);
    expect(page("-2")).toBe(1);
    expect(page("abc")).toBe(1);
    expect(page("1.5")).toBe(1);
    expect(page(undefined)).toBe(1);
  });
});

describe("inboxFilterSchema", () => {
  it("keeps valid values, drops invalid ones and ignores old tab params", () => {
    expect(inboxFilterSchema.parse({})).toEqual({
      page: 1,
      from: undefined,
      to: undefined,
    });
    const parsed = inboxFilterSchema.parse({
      tab: "todo",
      from: "2026-01-31",
      to: "x",
      page: "3",
    });
    expect(parsed).toEqual({ from: "2026-01-31", to: undefined, page: 3 });
    expect(inboxFilterSchema.parse({ page: "-2" }).page).toBe(1);
  });

  it("swaps a reversed date range so it still matches", () => {
    expect(
      inboxFilterSchema.parse({ from: "2026-03-31", to: "2026-03-01" }),
    ).toEqual({ from: "2026-03-01", to: "2026-03-31", page: 1 });
    expect(
      inboxFilterSchema.parse({ from: "2026-03-01", to: "2026-03-31" }),
    ).toEqual({ from: "2026-03-01", to: "2026-03-31", page: 1 });
  });
});
