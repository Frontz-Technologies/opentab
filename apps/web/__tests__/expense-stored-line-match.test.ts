import { describe, it, expect } from "vitest";
import {
  matchStoredLines,
  savedLineTotal,
} from "@/app/(app)/expenses/stored-line-match";

// A is 10.00 at 24 % (recomputes to 12.40, stored 12.50), B is 20.00 at 24 %
// (recomputes to 24.80, stored 25.00). The saved total is 37.50.
const A = {
  id: "a",
  quantity: "1",
  unitPrice: "10.00",
  taxRate: "24.00",
  taxAmount: "2.50",
  lineTotal: "12.50",
};
const B = {
  ...A,
  id: "b",
  unitPrice: "20.00",
  taxAmount: "5.00",
  lineTotal: "25.00",
};
const stored = [A, B];

describe("savedLineTotal", () => {
  it("keeps B's stored amount when A is deleted", () => {
    expect(savedLineTotal([B], stored, true)).toEqual({
      totalCents: 2500,
      taxCents: 500,
      edited: true,
    });
  });

  it("keeps the total and reports no edit when the lines swap", () => {
    expect(savedLineTotal([B, A], stored, true)).toEqual({
      totalCents: 3750,
      taxCents: 750,
      edited: false,
    });
  });

  it("counts a made-up id as a new line with the amount the form computed", () => {
    const fresh = { ...A, id: "x", lineTotal: "12.40" };
    expect(savedLineTotal([fresh, B], stored, true)).toEqual({
      totalCents: 3740,
      taxCents: 750,
      edited: true,
    });
  });

  it("tells two identical lines apart by id", () => {
    const first = { ...A, id: "1", lineTotal: "12.50" };
    const second = { ...A, id: "2", lineTotal: "12.60" };
    expect(savedLineTotal([second], [first, second], true).totalCents).toBe(
      1260,
    );
  });

  it("counts a repeated id once", () => {
    const copy = { ...A, lineTotal: "12.40" };
    expect(savedLineTotal([A, copy], stored, true)).toEqual({
      totalCents: 2490,
      taxCents: 500,
      edited: true,
    });
  });

  it("recomputes every line when the tax mode changed", () => {
    const moved = [
      { ...A, lineTotal: "10.00" },
      { ...B, lineTotal: "20.00" },
    ];
    expect(savedLineTotal(moved, stored, false)).toEqual({
      totalCents: 3000,
      taxCents: 750,
      edited: true,
    });
  });
});

describe("matchStoredLines", () => {
  it("ignores lines without an id", () => {
    expect(matchStoredLines([{}, { id: "a" }], stored)).toEqual([undefined, A]);
  });
});
