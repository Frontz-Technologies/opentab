import { describe, it, expect } from "vitest";
import {
  allowedActions,
  resolveAction,
  ACTIONS,
  KIND_STATUSES,
  type DocState,
} from "@/lib/books/transitions";
import { KINDS } from "@/lib/books/kinds";

function doc(over: Partial<DocState>): DocState {
  return {
    kind: "invoice",
    status: "draft",
    issuer: "opentab",
    origin: "manual",
    paidTotal: "0.00",
    credited: false,
    openBalance: "0.00",
    deletedAt: null,
    ...over,
  };
}

describe("allowedActions", () => {
  it("invoice draft -> update, delete, issue, send", () => {
    expect(allowedActions(doc({}))).toEqual([
      "update",
      "delete",
      "issue",
      "send",
    ]);
  });

  it("invoice issued unpaid with open balance -> send, record_payment, void", () => {
    expect(
      allowedActions(doc({ status: "issued", openBalance: "124.00" })),
    ).toEqual(["send", "record_payment", "void"]);
  });

  it("invoice issued partly paid -> no void, void_payment hint on refusal", () => {
    const d = doc({
      status: "issued",
      paidTotal: "50.00",
      openBalance: "74.00",
    });
    expect(allowedActions(d)).toEqual(["send", "record_payment"]);
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "record_payment", "void_payment"],
    });
  });

  it("invoice issued fully paid -> send only; void names void_payment", () => {
    const d = doc({ status: "issued", paidTotal: "124.00" });
    expect(allowedActions(d)).toEqual(["send"]);
    expect(resolveAction(d, "record_payment")).toEqual({
      ok: false,
      allowed: ["send"],
    });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "void_payment"],
    });
  });

  it("rejects a money value that is not a number", () => {
    expect(() =>
      allowedActions(doc({ status: "issued", paidTotal: "abc" })),
    ).toThrow();
  });

  it("invoice issued zero-total -> send, void", () => {
    expect(allowedActions(doc({ status: "issued" }))).toEqual(["send", "void"]);
  });

  it("invoice issued external with open balance -> record_payment, void", () => {
    expect(
      allowedActions(
        doc({ status: "issued", issuer: "external", openBalance: "10.00" }),
      ),
    ).toEqual(["record_payment", "void"]);
  });

  it("soft-deleted draft -> restore only", () => {
    const d = doc({ deletedAt: new Date() });
    expect(allowedActions(d)).toEqual(["restore"]);
    expect(resolveAction(d, "restore")).toEqual({ ok: true, to: null });
  });

  it("quote draft -> update, delete, send", () => {
    expect(allowedActions(doc({ kind: "quote" }))).toEqual([
      "update",
      "delete",
      "send",
    ]);
  });

  it("quote sent -> accept, reject", () => {
    expect(allowedActions(doc({ kind: "quote", status: "sent" }))).toEqual([
      "accept",
      "reject",
    ]);
  });

  it("quote accepted -> convert", () => {
    expect(allowedActions(doc({ kind: "quote", status: "accepted" }))).toEqual([
      "convert",
    ]);
  });

  it("proforma issued -> convert, void", () => {
    expect(allowedActions(doc({ kind: "proforma", status: "issued" }))).toEqual(
      ["convert", "void"],
    );
  });

  it("bill booked with open balance -> update, record_payment, void", () => {
    expect(
      allowedActions(
        doc({
          kind: "bill",
          status: "booked",
          issuer: "external",
          openBalance: "10.00",
        }),
      ),
    ).toEqual(["update", "record_payment", "void"]);
  });

  it("bill void -> no actions", () => {
    expect(
      allowedActions(doc({ kind: "bill", status: "void", issuer: "external" })),
    ).toEqual([]);
  });

  it("supplier_credit booked -> update, void", () => {
    expect(
      allowedActions(
        doc({ kind: "supplier_credit", status: "booked", issuer: "external" }),
      ),
    ).toEqual(["update", "void"]);
  });

  it("credit_note issued -> send, void", () => {
    expect(
      allowedActions(doc({ kind: "credit_note", status: "issued" })),
    ).toEqual(["send", "void"]);
  });

  it("debit_note issued with open balance -> send, record_payment, void", () => {
    expect(
      allowedActions(
        doc({ kind: "debit_note", status: "issued", openBalance: "5.00" }),
      ),
    ).toEqual(["send", "record_payment", "void"]);
  });

  it("invoice issued with an issued credit note -> no void, void_credit_note hint", () => {
    const d = doc({
      status: "issued",
      openBalance: "62.00",
      credited: true,
    });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "record_payment", "void_credit_note"],
    });
  });

  it("invoice issued fully credited -> void names void_credit_note", () => {
    const d = doc({ status: "issued", credited: true });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "void_credit_note"],
    });
  });

  it("invoice issued paid and credited -> void names void_payment first", () => {
    const d = doc({
      status: "issued",
      paidTotal: "100.00",
      credited: true,
      openBalance: "86.00",
    });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "record_payment", "void_payment"],
    });
  });

  it("invoice issued elsewhere with credits -> record_payment, void", () => {
    expect(
      allowedActions(
        doc({
          status: "issued",
          issuer: "external",
          credited: true,
          openBalance: "186.00",
        }),
      ),
    ).toEqual(["record_payment", "void"]);
  });

  it("imported invoice with credits -> no void, void_credit_note hint", () => {
    const d = doc({
      status: "issued",
      issuer: "external",
      origin: "import",
      credited: true,
      openBalance: "186.00",
    });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["record_payment", "void_credit_note"],
    });
  });

  it("external invoice from a sync with credits -> void allowed", () => {
    expect(
      allowedActions(
        doc({
          status: "issued",
          issuer: "external",
          origin: "integration",
          credited: true,
          openBalance: "186.00",
        }),
      ),
    ).toEqual(["record_payment", "void"]);
  });

  it("debit_note issued with an issued credit note -> no void, void_credit_note hint", () => {
    const d = doc({
      kind: "debit_note",
      status: "issued",
      openBalance: "62.00",
      credited: true,
    });
    expect(resolveAction(d, "void")).toEqual({
      ok: false,
      allowed: ["send", "record_payment", "void_credit_note"],
    });
  });
});

describe("resolveAction", () => {
  it("invoice draft issue -> issued", () => {
    expect(resolveAction(doc({}), "issue")).toEqual({ ok: true, to: "issued" });
  });

  it("record_payment keeps the status", () => {
    expect(
      resolveAction(
        doc({ status: "issued", openBalance: "5.00" }),
        "record_payment",
      ),
    ).toEqual({ ok: true, to: null });
  });

  it("refuses record_payment with nothing open, without a hint", () => {
    expect(resolveAction(doc({ status: "issued" }), "record_payment")).toEqual({
      ok: false,
      allowed: ["send", "void"],
    });
  });

  it("invoice draft void -> refused with the allowed list", () => {
    expect(resolveAction(doc({}), "void")).toEqual({
      ok: false,
      allowed: ["update", "delete", "issue", "send"],
    });
  });

  it("unknown action -> refused with allowedActions", () => {
    const d = doc({});
    expect(resolveAction(d, "nonsense")).toEqual({
      ok: false,
      allowed: allowedActions(d),
    });
  });

  it("quote draft update keeps the status", () => {
    expect(resolveAction(doc({ kind: "quote" }), "update")).toEqual({
      ok: true,
      to: null,
    });
  });
});

describe("ACTIONS consistency with KIND_STATUSES", () => {
  it.each(KINDS)("every entry for %s uses known statuses", (kind) => {
    const statuses = KIND_STATUSES[kind];
    for (const entry of ACTIONS[kind]) {
      for (const from of entry.from) expect(statuses).toContain(from);
      if (entry.to !== null) expect(statuses).toContain(entry.to);
    }
  });
});
