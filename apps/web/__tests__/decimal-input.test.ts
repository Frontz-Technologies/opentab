import { describe, it, expect } from "vitest";
import { z } from "zod";
import { normalizeMoneyString } from "@/lib/validation";
import {
  decimalInput,
  readDecimal,
  NUMBER_INVALID_MESSAGE,
} from "@/lib/entities/number-input";

describe("readDecimal: written amounts that were read before and still are", () => {
  // Today's reader (the one the receipt reading still uses) is the oracle:
  // every text it accepts with at most 2 decimals gives the same value here.
  const same = [
    "10",
    "10.5",
    "10,5",
    "€10",
    "$ 10.50",
    "1.234,50",
    "1,234.50",
    "1 234,5",
    "1 234,5",
    "1'234.5",
    "1.234.567",
    "1,234,567",
    "0",
    "0.00",
    "24.00",
    "0,5",
    "100",
    "10€",
    "10 €",
    "€ 10",
    "£1.234,5",
  ];
  it.each(same)("reads %s as before", (text) => {
    const today = normalizeMoneyString(text, "BAD", 2);
    expect(today).not.toBe("BAD");
    expect(readDecimal(text, 2)).toBe(today);
  });

  it("reads the two amounts the plan names", () => {
    expect(readDecimal("1.234,50", 2)).toBe("1234.5");
    expect(readDecimal("€10", 2)).toBe("10");
  });

  it("keeps a 4-decimal quantity, and the dot of 1.234", () => {
    expect(readDecimal("1.2345", 4)).toBe("1.2345");
    expect(readDecimal("0,5", 4)).toBe("0.5");
    expect(readDecimal("1.234", 4)).toBe("1.234");
    expect(readDecimal(1.234, 4)).toBe("1.234");
  });

  it("reads numbers, and the same text twice gives the same value", () => {
    expect(readDecimal(24, 2)).toBe("24");
    expect(readDecimal(1234.5, 2)).toBe("1234.5");
    for (const t of ["24", "1234.5", "1.23", "0"]) {
      expect(readDecimal(readDecimal(t, 2), 2)).toBe(readDecimal(t, 2));
    }
  });

  it("takes 0 and the text 0 as a value", () => {
    expect(readDecimal(0, 2)).toBe("0");
    expect(readDecimal("0", 2)).toBe("0");
    expect(readDecimal("0.00", 2)).toBe("0");
  });
});

describe("readDecimal: refused", () => {
  const refused2: unknown[] = [
    undefined,
    null,
    "",
    " ",
    "abc",
    "€",
    false,
    true,
    [],
    [5],
    {},
    -5,
    "-5",
    "+5",
    "0x10",
    "1e3",
    NaN,
    Infinity,
    1e-7,
    // More than 2 decimals is refused, never rounded.
    "0.9975",
    0.9975,
    "1.234",
    1.234,
    "0.004",
    "0.500",
    "1.000",
    // A lone separator before 3 digits can mean two amounts.
    "1,234",
    "12,345",
    "1.2.3",
    "1,2,3",
    "x".repeat(100),
    // Text that was read by dropping the signs and spaces, and so read wrong.
    "12€5",
    "€1€2",
    "€10€",
    "1 2",
    "1.2,34",
    "1,234,5",
    "1.234.567.89",
    "€1 0",
  ];
  it.each(refused2.map((v) => [JSON.stringify(v) ?? String(v), v]))(
    "refuses %s as a price",
    (_label, v) => {
      expect(readDecimal(v, 2)).toBeNull();
    },
  );

  it("refuses a 5th decimal of a quantity, and the comma of 1,234", () => {
    expect(readDecimal("1.23456", 4)).toBeNull();
    expect(readDecimal(0.00001, 4)).toBeNull();
    expect(readDecimal("1,234", 4)).toBeNull();
    expect(readDecimal("12,345", 4)).toBeNull();
  });

  it("refuses a quantity whose separators are not groups of three", () => {
    expect(readDecimal("1.5,000", 4)).toBeNull();
    expect(readDecimal("1 2", 4)).toBeNull();
    expect(readDecimal("12€5", 4)).toBeNull();
  });

  it("does not treat a zero lead as thousands: 0,500 is a half", () => {
    expect(readDecimal("0,500", 4)).toBe("0.5");
  });
});

describe("decimalInput", () => {
  const price = decimalInput(2);
  it("returns the decimal string, and refuses with the shared code", () => {
    expect(price.parse("1.234,50")).toBe("1234.5");
    expect(price.parse(0)).toBe("0");
    for (const bad of [undefined, null, "", "abc", "1,234", "0.9975", -1]) {
      const r = price.safeParse(bad);
      expect(r.success).toBe(false);
      if (!r.success)
        expect(r.error.issues[0].message).toBe(NUMBER_INVALID_MESSAGE);
    }
  });

  it("makes a JSON schema for the input, as numberInput does", () => {
    const json = z.toJSONSchema(z.object({ rate: price }), { io: "input" });
    expect(JSON.stringify(json)).toMatch(/number/);
    expect(JSON.stringify(json)).toMatch(/string/);
  });
});
