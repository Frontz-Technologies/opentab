import { describe, it, expect } from "vitest";
import { receiptNoticeOf } from "../lib/expenses/receipt-notice";

const line = (unitPrice: string, taxRate: string, quantity = "1") => ({
  quantity,
  unitPrice,
  taxRate,
});

const notice = (
  items: ReturnType<typeof line>[],
  usesInclusiveTax: boolean,
  totalAmount: string | null,
  vatAmount: string | null = null,
  extra: { linesRead?: boolean; refusedDismissed?: boolean } = {},
) =>
  receiptNoticeOf({
    items,
    usesInclusiveTax,
    currency: "EUR",
    totalAmount,
    vatAmount,
    linesRead: false,
    ...extra,
  });

describe("receiptNoticeOf: the form against the printed total", () => {
  it.each([
    ["two rates, VAT included", [line("5.00", "24"), line("3.20", "13")], true],
    [
      "before VAT, one cent of rounding",
      [line("21.16", "24"), line("9.73", "24"), line("5.40", "24")],
      false,
    ],
  ])("says nothing when %s agree", (_name, items, inclusive) => {
    expect(notice(items, inclusive, inclusive ? "8.20" : "45.00")).toBeNull();
  });

  it("allows a difference of exactly 2 cents and no more", () => {
    expect(notice([line("10.00", "24")], true, "10.02")).toBeNull();
    expect(notice([line("10.00", "24")], true, "10.03")).toMatchObject({
      total: { form: "10.00", printed: "10.03" },
    });
  });

  it("shows both amounts when the user turned the switch off by hand", () => {
    const items = [line("5.00", "24"), line("3.20", "13")];
    expect(notice(items, false, "8.20")).toMatchObject({
      total: { form: "9.82", printed: "8.20" },
    });
  });

  it("shows tax withheld: the form books 124.00, the paper prints 104", () => {
    expect(notice([line("100.00", "24")], false, "104", "24")).toMatchObject({
      total: { form: "124.00", printed: "104.00" },
    });
  });

  it("reads the printed total like the form does: 45,50 is 45.50", () => {
    expect(notice([line("45.50", "0")], true, "45,50")).toBeNull();
  });

  it("says a printed total was not taken over when it is not a plain amount", () => {
    expect(notice([line("12.00", "24")], true, "1,234.50")).toEqual({
      total: null,
      vat: null,
      totalRefused: "1,234.50",
      totalMissing: false,
    });
  });

  it("still says it without lines, and compares nothing", () => {
    expect(notice([], true, "1,234.50")).toEqual({
      total: null,
      vat: null,
      totalRefused: "1,234.50",
      totalMissing: false,
    });
    expect(notice([], true, "12.00", "2.00")).toBeNull();
  });

  it("says nothing about a refused total the user dismissed", () => {
    expect(
      notice([line("12.00", "24")], true, "1,234.50", null, {
        refusedDismissed: true,
      }),
    ).toBeNull();
  });

  it("says nothing without a printed total on lines the user typed", () => {
    expect(notice([line("12.00", "24")], true, null)).toBeNull();
    expect(notice([line("12.00", "24")], true, "  ")).toBeNull();
  });

  it("says the total could not be read when the lines came from the read", () => {
    const read = { linesRead: true };
    const expected = {
      total: null,
      vat: null,
      totalRefused: null,
      totalMissing: true,
    };
    expect(notice([line("12.00", "24")], true, null, null, read)).toEqual(
      expected,
    );
    expect(notice([line("12.00", "24")], true, "  ", null, read)).toEqual(
      expected,
    );
    expect(notice([], true, null, null, read)).toBeNull();
    expect(notice([line("12.00", "24")], true, "12.00", null, read)).toBeNull();
  });
});

describe("receiptNoticeOf: the VAT", () => {
  it("compares the VAT only when every line has a rate", () => {
    const items = [line("100.00", "13")];
    expect(notice(items, false, "113.00", "24.00")).toMatchObject({
      total: null,
      vat: { form: "13.00", printed: "24.00" },
    });
    expect(notice([line("100.00", "")], true, "100.00", "24.00")).toBeNull();
  });

  it("allows 0.005 per line on top of 2 cents", () => {
    const items = Array.from({ length: 4 }, () => line("10.00", "24"));
    // 4 x 2.40 = 9.60 on top; 4 lines allow 0.04.
    expect(notice(items, false, "49.60", "9.64")).toBeNull();
    expect(notice(items, false, "49.60", "9.65")).not.toBeNull();
  });
});

describe("receiptNoticeOf: an empty rate", () => {
  it("does not compare a total before VAT, which has no VAT yet", () => {
    expect(notice([line("100.00", "")], false, "124.00")).toBeNull();
  });

  it("still compares a total with VAT included", () => {
    expect(notice([line("12.00", "")], true, "12.00")).toBeNull();
    expect(notice([line("12.00", "")], true, "15.00")).toMatchObject({
      total: { form: "12.00", printed: "15.00" },
    });
  });
});
