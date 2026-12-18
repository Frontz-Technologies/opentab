import { describe, expect, it } from "vitest";
import { decide } from "@/lib/documents/decide";
import { identityOfSale } from "@/lib/documents/identity-sale";
import type {
  Candidate,
  DocumentIdentity,
} from "@/lib/documents/reconcile-types";

const idn = (o: Partial<DocumentIdentity> = {}): DocumentIdentity => ({
  direction: "sale",
  docType: "invoice",
  partyTaxId: "987654321",
  partyName: "Fictional Client",
  number: "A40",
  bareNumber: "40",
  issueDate: "2026-03-10",
  currency: "EUR",
  amount: "124.00",
  bookedVat: "24.00",
  ...o,
});

const inv = (id: string, o: Partial<DocumentIdentity> = {}): Candidate => ({
  target: { type: "invoice", id },
  identity: idn({ bareNumber: undefined, ...o }),
});

const credit = (id: string, o: Partial<DocumentIdentity> = {}): Candidate => ({
  target: { type: "credit_note", id },
  identity: idn({ docType: "credit_note", bareNumber: undefined, ...o }),
});

const sibling = (
  id: string,
  o: Partial<DocumentIdentity> = {},
  type: "invoice" | "credit_note" = "invoice",
): Candidate => ({
  target: { type, id },
  identity: idn({ rowId: `row-${id}`, ...o }),
});

const decideWith = (
  id: DocumentIdentity,
  pool: Candidate[],
  booked: Candidate[] = [],
) => decide(id, { booked, pool });

const linkTo = (id: string, via = "number_amount", type = "invoice") => ({
  kind: "link",
  target: { type, id },
  via,
});

describe("decide, sales: the same number", () => {
  it("SD-1 links one invoice with the same number, client, amount, VAT and currency", () => {
    expect(decideWith(idn(), [inv("i1")])).toEqual(linkTo("i1"));
  });

  it("SD-2 links whatever the dates (no window for a sale)", () => {
    expect(decideWith(idn({ issueDate: "2030-04-23" }), [inv("i1")])).toEqual(
      linkTo("i1"),
    );
  });

  it("SD-3 reviews another amount, 400 days apart, with the differences", () => {
    const d = decideWith(idn({ amount: "130.00", issueDate: "2027-04-14" }), [
      inv("i1"),
    ]);
    expect(d).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "invoice", id: "i1" }],
    });
    expect(d).toHaveProperty("differences", [
      { field: "amount", ours: "124.00", theirs: "130.00" },
      { field: "date", ours: "2026-03-10", theirs: "2027-04-14" },
    ]);
  });

  it("SD-4 reviews another VAT", () => {
    expect(decideWith(idn({ bookedVat: "10.00" }), [inv("i1")])).toHaveProperty(
      "differences",
      [{ field: "vat", ours: "24.00", theirs: "10.00" }],
    );
  });

  it("SD-5 reviews another currency", () => {
    const d = decideWith(idn({ currency: "USD" }), [inv("i1")]);
    expect(d).toMatchObject({ kind: "review", reason: "values_differ" });
    expect(d).toHaveProperty("differences", [
      { field: "currency", ours: "EUR", theirs: "USD" },
    ]);
  });

  it("SD-6 reviews another client tax ID", () => {
    const d = decideWith(idn({ partyTaxId: "111111111" }), [inv("i1")]);
    expect(d).toMatchObject({ kind: "review", reason: "values_differ" });
    expect(d).toHaveProperty(
      "differences",
      expect.arrayContaining([expect.objectContaining({ field: "party" })]),
    );
  });

  it("SD-7 reviews when the invoice has no tax ID and the record has one", () => {
    expect(decideWith(idn(), [inv("i1", { partyTaxId: "" })])).toMatchObject({
      kind: "review",
      reason: "values_differ",
    });
  });

  it("SD-8 links two empty tax IDs (a retail receipt)", () => {
    expect(
      decideWith(idn({ partyTaxId: "" }), [inv("i1", { partyTaxId: "" })]),
    ).toEqual(linkTo("i1"));
  });

  it("SD-9 links an invoice that holds the amount before or after withholding", () => {
    const withheld = idn({
      amount: "124.00",
      amountAfterWithholding: "114.00",
    });
    expect(decideWith(withheld, [inv("i1", { amount: "124.00" })])).toEqual(
      linkTo("i1"),
    );
    expect(decideWith(withheld, [inv("i1", { amount: "114.00" })])).toEqual(
      linkTo("i1"),
    );
    expect(
      decideWith(withheld, [inv("i1", { amount: "100.00" })]),
    ).toMatchObject({ kind: "review", reason: "values_differ" });
  });

  it("SD-10 matches a bare number of the record, not the reverse", () => {
    expect(decideWith(idn(), [inv("i1", { number: "40" })])).toEqual(
      linkTo("i1"),
    );
    expect(
      decideWith(idn({ number: "40", bareNumber: "40" }), [
        inv("i1", { number: "A40" }),
      ]),
    ).toEqual({ kind: "new" });
  });
});

describe("decide, sales: cancelled and several", () => {
  it("SD-11 reviews a cancelled invoice with equal values as cancelled", () => {
    const d = decideWith(idn(), [inv("i1", { cancelled: true })]);
    expect(d).toMatchObject({ kind: "review", reason: "cancelled" });
    expect(d).toHaveProperty("differences", []);
  });

  it("SD-11b a cancelled document is the reason whatever else differs", () => {
    for (const make of [inv, credit]) {
      const d = decideWith(
        idn({ docType: make === credit ? "credit_note" : "invoice" }),
        [make("c1", { cancelled: true, issueDate: "2026-03-20" })],
      );
      expect(d).toMatchObject({ kind: "review", reason: "cancelled" });
      expect(d).toMatchObject({
        differences: [expect.objectContaining({ field: "date" })],
      });
    }
  });

  it("SD-25b a cancelled UID sibling is the reason, though its values differ too", () => {
    const d = decideWith(
      idn({ sourceUid: "U1", amount: "130.00" }),
      [],
      [sibling("i1", { sourceUid: "U1", cancelled: true })],
    );
    expect(d).toMatchObject({ kind: "review", reason: "cancelled" });
    expect(d).toMatchObject({
      differences: [expect.objectContaining({ field: "amount" })],
    });
  });

  it("SD-12 links the live one of a live and a cancelled candidate", () => {
    expect(
      decideWith(idn(), [inv("i1", { cancelled: true }), inv("i2")]),
    ).toEqual(linkTo("i2"));
  });

  it("SD-13 links the only one that agrees of two live candidates", () => {
    expect(
      decideWith(idn(), [inv("i1", { amount: "99.00" }), inv("i2")]),
    ).toEqual(linkTo("i2"));
  });

  it("SD-14 reviews several with no value compare when none agrees", () => {
    const d = decideWith(idn(), [
      inv("i1", { amount: "99.00" }),
      inv("i2", { amount: "98.00" }),
    ]);
    expect(d).toMatchObject({
      kind: "review",
      reason: "several",
      candidates: [
        { type: "invoice", id: "i1" },
        { type: "invoice", id: "i2" },
      ],
    });
    expect(d).toHaveProperty("differences", []);
  });

  it("SD-15 reviews several when both agree", () => {
    expect(decideWith(idn(), [inv("i1"), inv("i2")])).toMatchObject({
      kind: "review",
      reason: "several",
    });
  });
});

describe("decide, sales: a number missing", () => {
  const noNumber = (o: Partial<DocumentIdentity> = {}) =>
    idn({ number: "", bareNumber: "", ...o });

  it("SD-16 reviews number_missing within 7 days with the same client, amount and currency", () => {
    expect(
      decideWith(noNumber({ issueDate: "2026-03-13" }), [inv("i1")]),
    ).toMatchObject({ kind: "review", reason: "number_missing" });
  });

  it("SD-16 is new at 8 days, without a tax ID and without a date", () => {
    expect(
      decideWith(noNumber({ issueDate: "2026-03-18" }), [inv("i1")]),
    ).toEqual({ kind: "new" });
    expect(decideWith(noNumber({ partyTaxId: "" }), [inv("i1")])).toEqual({
      kind: "new",
    });
    expect(decideWith(noNumber({ issueDate: null }), [inv("i1")])).toEqual({
      kind: "new",
    });
  });

  it("SD-17 reviews number_missing when the invoice has no number", () => {
    expect(decideWith(idn(), [inv("i1", { number: "" })])).toMatchObject({
      kind: "review",
      reason: "number_missing",
    });
  });

  it("SD-24 never links a sale with no amount through amountAgrees; with no number it is new", () => {
    expect(decideWith(noNumber({ amount: null }), [inv("i1")])).toEqual({
      kind: "new",
    });
    expect(decideWith(idn({ amount: null }), [inv("i1")])).toMatchObject({
      kind: "review",
      reason: "values_differ",
    });
  });
});

describe("decide, sales: booked siblings", () => {
  it("SD-18 links the invoice of a sibling with the same UID, then the same MARK", () => {
    expect(
      decideWith(
        idn({ sourceUid: "U1" }),
        [],
        [sibling("i1", { sourceUid: "U1" })],
      ),
    ).toEqual(linkTo("i1", "uid"));
    expect(
      decideWith(
        idn({ sourceMark: "M1" }),
        [],
        [sibling("i1", { sourceMark: "M1" })],
      ),
    ).toEqual(linkTo("i1", "mark"));
  });

  it("SD-18 reviews source_differs with the amount, and the closer sibling wins", () => {
    const d = decideWith(
      idn({ sourceUid: "U1", amount: "130.00" }),
      [],
      [
        sibling("i1", { sourceUid: "U1", amount: "100.00" }),
        sibling("i2", { sourceUid: "U1", amount: "125.00" }),
      ],
    );
    expect(d).toMatchObject({
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "invoice", id: "i2" }],
    });
    expect(d).toHaveProperty("differences", [
      { field: "amount", ours: "125.00", theirs: "130.00" },
    ]);
  });
});

describe("decide, sales: kinds never mix", () => {
  it("SD-19 a credit note record and an invoice with the same number are new, both ways", () => {
    expect(decideWith(idn({ docType: "credit_note" }), [inv("i1")])).toEqual({
      kind: "new",
    });
    expect(decideWith(idn(), [credit("c1")])).toEqual({ kind: "new" });
  });

  it("SD-20 a purchase never meets an invoice, a sale never meets an expense", () => {
    expect(decideWith(idn({ direction: "purchase" }), [inv("i1")])).toEqual({
      kind: "new",
    });
    expect(
      decideWith(idn(), [
        {
          target: { type: "expense", id: "e1" },
          identity: idn({ direction: "purchase" }),
        },
      ]),
    ).toEqual({ kind: "new" });
  });
});

describe("decide, sales: needs a person and the sign", () => {
  it("SD-21 a record with no amount and the same number reviews, never links", () => {
    expect(decideWith(idn({ amount: null }), [inv("i1")])).toMatchObject({
      kind: "review",
      reason: "values_differ",
    });
  });

  it("SD-22 a record with a review reason never links", () => {
    expect(
      decideWith(idn({ reviewReason: "unreadable" }), [inv("i1")]),
    ).toMatchObject({ kind: "review", reason: "needs_person" });
  });

  it("SD-23 a credit note stored as -50.00 and a record of 50.00 agree", () => {
    const stored = identityOfSale(
      "credit_note",
      {
        number: "A 0040",
        contactVatNumber: "987654321",
        contactName: "Fictional Client",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        total: "-50.00",
        taxAmount: "-9.68",
        cancelled: false,
      },
      "GR",
    );
    expect(
      decideWith(
        idn({ docType: "credit_note", amount: "50.00", bookedVat: "9.68" }),
        [{ target: { type: "credit_note", id: "c1" }, identity: stored }],
      ),
    ).toEqual(linkTo("c1", "number_amount", "credit_note"));
  });

  it("SD-25 a sibling whose invoice is cancelled reviews, never links", () => {
    expect(
      decideWith(
        idn({ sourceUid: "U1" }),
        [],
        [sibling("i1", { sourceUid: "U1", cancelled: true })],
      ),
    ).toMatchObject({
      kind: "review",
      reason: "cancelled",
      candidates: [{ type: "invoice", id: "i1" }],
    });
  });

  it("SD-27 a cancelled invoice does not make several: the live one is reviewed on its values", () => {
    const d = decideWith(idn(), [
      inv("i1", { cancelled: true }),
      inv("i2", { amount: "130.00" }),
    ]);
    expect(d).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "invoice", id: "i2" }],
    });
  });

  it("SD-26 a review that names a difference never has an empty list", () => {
    const cancelled = { cancelled: true };
    const cases = [
      decideWith(idn(), [inv("i1", cancelled)]),
      decideWith(
        idn({ sourceUid: "U1" }),
        [],
        [sibling("i1", { sourceUid: "U1", ...cancelled })],
      ),
      decideWith(
        idn({ sourceMark: "M1" }),
        [],
        [sibling("i1", { sourceMark: "M1", ...cancelled })],
      ),
      decideWith(idn({ amount: "130.00" }), [inv("i1")]),
      decideWith(
        idn({ sourceUid: "U1", amount: "130.00" }),
        [],
        [sibling("i1", { sourceUid: "U1" })],
      ),
    ];
    for (const d of cases) {
      if (d.kind !== "review") throw new Error("expected a review");
      const needsList = ["values_differ", "source_differs"].includes(d.reason);
      expect(!needsList || d.differences.length > 0).toBe(true);
    }
  });
});
