import { describe, expect, it } from "vitest";
import {
  DocumentConflictError,
  InvalidContentError,
  InvalidLinkError,
  PeriodClosedError,
} from "@/lib/books";
import { SaleRefused, saleRefusal } from "@/lib/import/sales/refusal";

describe("saleRefusal", () => {
  it("maps PeriodClosedError to errorPeriodClosed with the date", () => {
    const refusal = saleRefusal(
      new PeriodClosedError("2026-01-05", "2026-01-01", "2026-01-31"),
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
      const refusal = saleRefusal(e);
      expect(refusal?.key).toBe("errorRowRefused");
      expect(refusal?.values).toEqual({});
    }
  });

  it("maps row errors (SQLSTATE 22 or 23) to errorRowRefused", () => {
    for (const e of [{ code: "22001" }, { cause: { code: "23505" } }]) {
      expect(saleRefusal(e)?.key).toBe("errorRowRefused");
    }
  });

  it("returns a SaleRefused unchanged", () => {
    const refusal = new SaleRefused("errorRowRefused", { date: "x" });
    expect(saleRefusal(refusal)).toBe(refusal);
  });

  it("returns null for anything else", () => {
    expect(saleRefusal(new Error("boom"))).toBeNull();
    expect(saleRefusal({ code: "08006" })).toBeNull();
  });
});
