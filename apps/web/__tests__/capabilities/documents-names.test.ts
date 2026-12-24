import { describe, expect, expectTypeOf, it } from "vitest";
import { KINDS, entriesOf } from "@/lib/books";
import { registry } from "@/lib/capabilities";
import type { CapabilityName, CapabilityOutput } from "@/lib/capabilities";

describe("K-8 the names and outputs of the document capabilities are typed", () => {
  it("accepts the names the action map gives and refuses the others", () => {
    const names: CapabilityName[] = [
      "issue_invoice",
      "void_bill",
      "restore_quote",
      "accept_quote",
      "record_payment_bill",
      "search_supplier_credits",
    ];
    // @ts-expect-error a bill is never issued
    const bad: CapabilityName = "issue_bill";
    // @ts-expect-error a supplier credit takes no payment
    const noPay: CapabilityName = "record_payment_supplier_credit";
    // @ts-expect-error convert has no capability yet
    const convert: CapabilityName = "convert_quote";
    expect([names.length, bad, noPay, convert].length).toBe(4);
  });

  it("types the output by the prefix of the name", () => {
    expectTypeOf<CapabilityOutput<"search_invoices">>().toHaveProperty("total");
    expectTypeOf<CapabilityOutput<"get_bill">>().toHaveProperty("lines");
    expectTypeOf<CapabilityOutput<"record_payment_invoice">>().toHaveProperty(
      "paymentId",
    );
    expectTypeOf<CapabilityOutput<"issue_invoice">>().not.toHaveProperty(
      "paymentId",
    );
  });

  it("registers exactly the names the action map implies", () => {
    const expected = KINDS.flatMap((kind) => {
      const acts = entriesOf(kind).map((e) => e.action);
      return [
        `search_${kind}s`,
        `get_${kind}`,
        `create_${kind}`,
        ...acts
          .filter((a) => a !== "convert")
          .map(
            (a) => `${a === "record_payment" ? "record_payment" : a}_${kind}`,
          ),
        ...(acts.includes("delete") ? [`restore_${kind}`] : []),
      ];
    });
    const registered = registry.capabilities
      .filter((c) => (KINDS as readonly string[]).includes(c.entity))
      .map((c) => c.name);
    expect(registered.sort()).toEqual(expected.sort());
  });
});
