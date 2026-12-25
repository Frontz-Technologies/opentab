import { describe, expect, it } from "vitest";
import { recordPaymentSchema, searchPaymentsSchema } from "@/lib/entities";

const ID = "11111111-1111-4111-8111-111111111111";
const base = { id: ID, paidOn: "2026-03-11", amount: "50.00" };

describe("recordPaymentSchema", () => {
  it.each([
    ["minimal", base],
    ["amount without decimals", { ...base, amount: "50" }],
    ["with exchangeRate", { ...base, exchangeRate: "0.92" }],
    ["with contactId", { ...base, contactId: ID }],
    ["with reference", { ...base, reference: "R1" }],
    [
      "null contactId, reference and notes",
      { ...base, contactId: null, reference: null, notes: null },
    ],
  ])("accepts %s", (_name, input) => {
    expect(recordPaymentSchema.safeParse(input).success).toBe(true);
  });

  it.each([
    ["unknown key", { ...base, foo: 1 }],
    ["amount empty", { ...base, amount: "" }],
    ["amount too many decimals", { ...base, amount: "0.001" }],
    ["amount negative", { ...base, amount: "-1" }],
    ["amount null", { ...base, amount: null }],
    ["amount false", { ...base, amount: false }],
    ["amount array", { ...base, amount: [] }],
    ["exchangeRate empty", { ...base, exchangeRate: "" }],
    ["exchangeRate null", { ...base, exchangeRate: null }],
    ["exchangeRate zero", { ...base, exchangeRate: "0" }],
    ["exchangeRate not a number", { ...base, exchangeRate: "abc" }],
    ["paidOn not a day", { ...base, paidOn: "2026-02-30" }],
    ["paidOn empty", { ...base, paidOn: "" }],
    ["paidOn null", { ...base, paidOn: null }],
    ["contactId not a uuid", { ...base, contactId: "abc" }],
    ["id not a uuid", { ...base, id: "abc" }],
    ["missing id", { paidOn: base.paidOn, amount: base.amount }],
    ["missing paidOn", { id: ID, amount: base.amount }],
    ["missing amount", { id: ID, paidOn: base.paidOn }],
  ])("refuses %s", (_name, input) => {
    expect(recordPaymentSchema.safeParse(input).success).toBe(false);
  });
});

describe("searchPaymentsSchema", () => {
  it.each([
    ["empty", {}],
    ["limit", { limit: 50 }],
    ["status", { status: "void" }],
    ["direction and paidFrom", { direction: "in", paidFrom: "2026-01-01" }],
    ["offset zero", { offset: 0 }],
  ])("accepts %s", (_name, input) => {
    expect(searchPaymentsSchema.safeParse(input).success).toBe(true);
  });

  it.each([
    ["limit too high", { limit: 51 }],
    ["limit zero", { limit: 0 }],
    ["offset negative", { offset: -1 }],
    ["status unknown", { status: "gone" }],
    ["direction unknown", { direction: "x" }],
    ["paidFrom invalid month", { paidFrom: "2026-13-01" }],
    ["documentId not a uuid", { documentId: "abc" }],
    ["unknown key", { foo: 1 }],
    ["dates reversed", { paidFrom: "2026-05-01", paidTo: "2026-04-01" }],
  ])("refuses %s", (_name, input) => {
    expect(searchPaymentsSchema.safeParse(input).success).toBe(false);
  });
});
