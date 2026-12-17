import { describe, expect, it } from "vitest";
import { diffIdentities } from "@/lib/documents/differences";
import type { DocumentIdentity } from "@/lib/documents/reconcile-types";

const idn = (o: Partial<DocumentIdentity> = {}): DocumentIdentity => ({
  direction: "purchase",
  docType: "invoice",
  partyTaxId: "123456789",
  partyName: "Fictional Supplies",
  number: "TPY12",
  issueDate: "2026-03-10",
  currency: "EUR",
  amount: "124.00",
  bookedVat: "24.00",
  ...o,
});

describe("diffIdentities", () => {
  it("returns no differences for identical identities", () => {
    expect(diffIdentities(idn(), idn())).toEqual([]);
  });

  it("reports a differing amount", () => {
    expect(diffIdentities(idn(), idn({ amount: "130.00" }))).toEqual([
      { field: "amount", ours: "124.00", theirs: "130.00" },
    ]);
  });

  it("ignores an amount one side does not state", () => {
    expect(diffIdentities(idn({ amount: null }), idn())).toEqual([]);
    expect(diffIdentities(idn(), idn({ amount: null }))).toEqual([]);
  });

  it("ignores a VAT difference of 0.01 and reports one of 1.00", () => {
    expect(diffIdentities(idn(), idn({ bookedVat: "24.01" }))).toEqual([]);
    expect(diffIdentities(idn(), idn({ bookedVat: "25.00" }))).toEqual([
      { field: "vat", ours: "24.00", theirs: "25.00" },
    ]);
  });

  it("ignores a VAT one side does not state", () => {
    expect(diffIdentities(idn({ bookedVat: null }), idn())).toEqual([]);
    expect(diffIdentities(idn(), idn({ bookedVat: null }))).toEqual([]);
  });

  it("reports a differing currency but not a missing one", () => {
    expect(diffIdentities(idn(), idn({ currency: "USD" }))).toEqual([
      { field: "currency", ours: "EUR", theirs: "USD" },
    ]);
    expect(diffIdentities(idn({ currency: null }), idn())).toEqual([]);
    expect(diffIdentities(idn(), idn({ currency: null }))).toEqual([]);
  });

  it("reports a differing or missing date", () => {
    expect(diffIdentities(idn(), idn({ issueDate: "2026-04-01" }))).toEqual([
      { field: "date", ours: "2026-03-10", theirs: "2026-04-01" },
    ]);
    expect(diffIdentities(idn({ issueDate: null }), idn())).toEqual([
      { field: "date", ours: null, theirs: "2026-03-10" },
    ]);
  });

  it("reports a differing number, an empty one as null", () => {
    expect(diffIdentities(idn(), idn({ number: "TPY13" }))).toEqual([
      { field: "number", ours: "TPY12", theirs: "TPY13" },
    ]);
    expect(diffIdentities(idn({ number: "" }), idn())).toEqual([
      { field: "number", ours: null, theirs: "TPY12" },
    ]);
  });

  it("compares parties by tax id", () => {
    expect(diffIdentities(idn(), idn({ partyTaxId: "987654321" }))).toEqual([
      { field: "party", ours: "123456789", theirs: "987654321" },
    ]);
    expect(diffIdentities(idn({ partyTaxId: "" }), idn())).toEqual([
      { field: "party", ours: null, theirs: "123456789" },
    ]);
  });

  it("compares names only when neither side has a tax id", () => {
    const none = { partyTaxId: "" };
    expect(
      diffIdentities(
        idn({ ...none, partyName: "fictional supplies" }),
        idn({ ...none, partyName: " Fictional Supplies " }),
      ),
    ).toEqual([]);
    expect(
      diffIdentities(
        idn({ ...none, partyName: "Fictional Supplies" }),
        idn({ ...none, partyName: "Other Trader" }),
      ),
    ).toEqual([
      { field: "party", ours: "Fictional Supplies", theirs: "Other Trader" },
    ]);
  });

  it("returns the differences in a fixed order", () => {
    const diffs = diffIdentities(
      idn(),
      idn({
        amount: "130.00",
        bookedVat: "30.00",
        currency: "USD",
        issueDate: "2026-04-01",
        number: "TPY13",
        partyTaxId: "987654321",
      }),
    );
    expect(diffs.map((d) => d.field)).toEqual([
      "amount",
      "vat",
      "currency",
      "date",
      "number",
      "party",
    ]);
  });
});
