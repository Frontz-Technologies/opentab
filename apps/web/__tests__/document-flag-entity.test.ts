import { describe, it, expect } from "vitest";
import {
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
    expect(sourceRecordIdSchema.safeParse({ inboxItemId: UUID }).success).toBe(
      true,
    );
    expect(sourceRecordIdSchema.safeParse({ inboxItemId: "123" }).success).toBe(
      false,
    );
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
