import { describe, expect, it } from "vitest";
import {
  DocumentConflictError,
  InvalidContentError,
  InvalidLinkError,
  PeriodClosedError,
} from "@/lib/books";
import { SaleRefused, saleRefusal } from "@/lib/import/sales/refusal";

const group = {
  rowNumbers: [2, 3, 4],
  lines: [{}, {}, {}],
};

describe("saleRefusal", () => {
  it("maps PeriodClosedError to errorPeriodClosed with the date", () => {
    const refusal = saleRefusal(
      new PeriodClosedError("2026-01-05", "2026-01-01", "2026-01-31"),
      group,
    );
    expect(refusal).toBeInstanceOf(SaleRefused);
    expect(refusal?.key).toBe("errorPeriodClosed");
    expect(refusal?.values).toEqual({ date: "2026-01-05" });
  });

  it("maps document-writer errors to errorRowRefused", () => {
    for (const e of [
      new DocumentConflictError("duplicate", null),
      new InvalidContentError("too_many_decimals", "x"),
      new InvalidLinkError("over_credit", "x"),
    ]) {
      const refusal = saleRefusal(e, group);
      expect(refusal?.key).toBe("errorRowRefused");
      expect(refusal?.values).toEqual({});
    }
  });

  it("maps row errors (SQLSTATE 22 or 23) to errorRowRefused", () => {
    for (const e of [{ code: "22001" }, { cause: { code: "23505" } }]) {
      expect(saleRefusal(e, group)?.key).toBe("errorRowRefused");
    }
  });

  it("returns a SaleRefused unchanged", () => {
    const refusal = new SaleRefused("errorRowRefused", { date: "x" });
    expect(saleRefusal(refusal, group)).toBe(refusal);
  });

  it("returns null for anything else", () => {
    expect(saleRefusal(new Error("boom"), group)).toBeNull();
    expect(saleRefusal({ code: "08006" }, group)).toBeNull();
  });

  it("maps due_before_issue to errorDueBeforeIssue with the group's first row", () => {
    const refusal = saleRefusal(
      new InvalidContentError("due_before_issue", "x"),
      group,
    );
    expect(refusal?.key).toBe("errorDueBeforeIssue");
    expect(refusal?.values).toEqual({ row: "2" });
  });

  it("maps due_before_issue to the row holding the dueDate", () => {
    const refusal = saleRefusal(
      new InvalidContentError("due_before_issue", "x"),
      { ...group, lines: [{}, {}, { dueDate: "2026-01-01" }] },
    );
    expect(refusal?.values).toEqual({ row: "4" });
  });

  it("maps quantity_not_positive to errorQuantityNotPositive with the row of the line", () => {
    const refusal = saleRefusal(
      new InvalidContentError("quantity_not_positive", "x", undefined, 3),
      group,
    );
    expect(refusal?.key).toBe("errorQuantityNotPositive");
    expect(refusal?.values).toEqual({ row: "4" });
  });
});
