import { describe, expect, expectTypeOf, it } from "vitest";
import { ACTIONS, KINDS } from "@/lib/books";
import { DOCUMENT_SURFACES } from "@/lib/capabilities/areas/documents/surfaces";
import { registry } from "@/lib/capabilities";
import type { CapabilityName, CapabilityOutput } from "@/lib/capabilities";

describe("K-8 the names and outputs of the document capabilities are typed", () => {
  it("accepts the names the action map gives and refuses the others", () => {
    const names: CapabilityName[] = [
      "issue_invoice",
      "void_bill",
      "restore_quote",
      "accept_quote",
      "convert_quote",
      "record_payment_bill",
      "get_payment",
    ];
    // @ts-expect-error a bill is never issued
    const bad: CapabilityName = "issue_bill";
    // @ts-expect-error a supplier credit has no issue
    const noPay: CapabilityName = "issue_supplier_credit";
    // @ts-expect-error a credit note takes no payment
    const noMoney: CapabilityName = "record_payment_credit_note";
    expect([names.length, bad, noPay, noMoney].length).toBe(4);
  });

  it("types the output by the prefix of the name", () => {
    expectTypeOf<CapabilityOutput<"get_bill">>().toHaveProperty("lines");
    expectTypeOf<CapabilityOutput<"issue_invoice">>().toHaveProperty("status");
    expectTypeOf<CapabilityOutput<"record_payment_bill">>().toHaveProperty(
      "paymentId",
    );
    expectTypeOf<CapabilityOutput<"get_payment">>().toHaveProperty(
      "allocations",
    );
  });

  it("registers exactly the names the action map implies", () => {
    const offered = KINDS.filter((kind) => kind in DOCUMENT_SURFACES);
    const expected = offered
      .flatMap((kind) => {
        const acts = ACTIONS[kind].map((e) => e.action);
        return [
          `get_${kind}`,
          ...(kind === "supplier_credit" ? [] : [`search_${kind}s`]),
          `create_${kind}`,
          ...(acts.includes("issue") ? [`create_issued_${kind}`] : []),
          ...acts.filter((a) => a !== "convert").map((a) => `${a}_${kind}`),
          ...(acts.includes("delete") ? [`restore_${kind}`] : []),
        ];
      })
      .concat([
        "resolve_send_invoice",
        "resolve_send_credit_note",
        "cancel_copy_invoice",
        "convert_quote",
        // An inbox item: its bill typed, its file put on a bill, its supplier named.
        "create_bill_from_inbox",
        "check_bill_match",
        "link_inbox_file",
        "name_record_supplier",
        // What a person answers in the inbox, and a bill confirmed without VAT.
        "resolve_inbox_flag",
        "create_bill_from_record",
        "ignore_inbox_item",
        "confirm_no_vat",
      ]);
    const registered = registry.capabilities
      .filter((c) => (KINDS as readonly string[]).includes(c.entity))
      .map((c) => c.name);
    expect(registered.sort()).toEqual(expected.sort());
    expect(
      registry.capabilities
        .filter((c) => c.entity === "payment")
        .map((c) => c.name)
        .sort(),
    ).toEqual(["get_payment", "search_payments", "void_payment"]);
  });
});

describe("P-5 the amounts of a document have fixed names", () => {
  it("knows each total by name and refuses a misspelt one", () => {
    type Totals = CapabilityOutput<"get_bill">["totals"];
    expectTypeOf<Totals>().toHaveProperty("payableTotal");
    expectTypeOf<Totals>().toHaveProperty("paidTotal");
    const totals = {} as Totals;
    // @ts-expect-error no such total
    const typo = totals.payabelTotal;
    expect(typo).toBeUndefined();
  });
});
