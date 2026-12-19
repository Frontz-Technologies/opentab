import { describe, expect, it } from "vitest";
import { decide } from "@/lib/documents/decide";
import type {
  Candidate,
  DocumentIdentity,
} from "@/lib/documents/reconcile-types";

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

const exp = (id: string, o: Partial<DocumentIdentity> = {}): Candidate => ({
  target: { type: "expense", id },
  identity: idn(o),
});

const src = (id: string, o: Partial<DocumentIdentity> = {}): Candidate => ({
  target: { type: "source", id },
  identity: idn(o),
});

const linkTo = (id: string, via = "number_amount") => ({
  kind: "link",
  target: { type: "expense", id },
  via,
});

describe("decide", () => {
  it("links one expense with the same tax id, number, amount, currency, VAT and a date 5 days apart", () => {
    expect(
      decide(idn({ issueDate: "2026-03-15" }), {
        booked: [],
        pool: [exp("e1")],
      }),
    ).toEqual(linkTo("e1"));
  });

  it("reviews values_differ when the amount differs", () => {
    const d = decide(idn({ amount: "130.00" }), {
      booked: [],
      pool: [exp("e1")],
    });
    expect(d).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "expense", id: "e1" }],
    });
    expect(d).toHaveProperty("differences", [
      { field: "amount", ours: "124.00", theirs: "130.00" },
    ]);
  });

  it("reviews values_differ when the currency differs", () => {
    const d = decide(idn({ currency: "USD" }), {
      booked: [],
      pool: [exp("e1")],
    });
    expect(d).toMatchObject({ kind: "review", reason: "values_differ" });
    expect(d).toHaveProperty("differences", [
      { field: "currency", ours: "EUR", theirs: "USD" },
    ]);
  });

  it("reviews values_differ when the VAT differs, but links when the expense may be filled", () => {
    const pool = [exp("e1", { bookedVat: "0.00" })];
    const d = decide(idn(), { booked: [], pool });
    expect(d).toMatchObject({ kind: "review", reason: "values_differ" });
    expect(d).toHaveProperty("differences", [
      { field: "vat", ours: "0.00", theirs: "24.00" },
    ]);
    expect(
      decide(idn(), { booked: [], pool, fillable: new Set(["e1"]) }),
    ).toEqual(linkTo("e1"));
  });

  it("links when the arriving document does not state its VAT", () => {
    expect(
      decide(idn({ bookedVat: null }), {
        booked: [],
        pool: [exp("e1", { bookedVat: "0.00" })],
      }),
    ).toEqual(linkTo("e1"));
  });

  it("reviews several when two expenses share the number and all values", () => {
    expect(
      decide(idn(), { booked: [], pool: [exp("e1"), exp("e2")] }),
    ).toMatchObject({
      kind: "review",
      reason: "several",
      candidates: [
        { type: "expense", id: "e1" },
        { type: "expense", id: "e2" },
      ],
    });
  });

  it("files a same-number document from 120 days earlier as new (yearly restart)", () => {
    expect(
      decide(idn(), {
        booked: [],
        pool: [exp("e1", { issueDate: "2025-11-10" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("links at 90 days apart and files as new at 91 days apart", () => {
    expect(
      decide(idn(), {
        booked: [],
        pool: [exp("e1", { issueDate: "2025-12-10" })],
      }),
    ).toEqual(linkTo("e1"));
    expect(
      decide(idn(), {
        booked: [],
        pool: [exp("e1", { issueDate: "2025-12-09" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("reviews no_date when the arriving document has no issue date", () => {
    expect(
      decide(idn({ issueDate: null }), { booked: [], pool: [exp("e1")] }),
    ).toMatchObject({
      kind: "review",
      reason: "no_date",
      candidates: [{ type: "expense", id: "e1" }],
    });
  });

  it("SG-1 suggests, not reviews, when the arriving document has no number", () => {
    expect(
      decide(idn({ number: "", issueDate: "2026-03-13" }), {
        booked: [],
        pool: [exp("e1")],
      }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
  });

  it("SG-1 suggests when the existing expense has no number", () => {
    expect(
      decide(idn(), { booked: [], pool: [exp("e1", { number: "" })] }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
  });

  it("SG-1 suggests when the expense holds the amount after withholding", () => {
    expect(
      decide(idn({ amountAfterWithholding: "104.00" }), {
        booked: [],
        pool: [exp("e1", { number: "", amount: "104.00" })],
      }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
  });

  it("SG-1 suggests for a supplier known by name only, and not 8 days apart", () => {
    const named = { partyTaxId: "", number: "" };
    expect(
      decide(idn({ ...named, issueDate: "2026-03-13" }), {
        booked: [],
        pool: [exp("e1", { ...named, issueDate: "2026-03-10" })],
      }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
    expect(
      decide(idn({ number: "", issueDate: "2026-03-18" }), {
        booked: [],
        pool: [exp("e1")],
      }),
    ).toEqual({ kind: "new" });
  });

  it("reviews no_tax_id when the arriving document has no tax id", () => {
    expect(
      decide(idn({ partyTaxId: "", issueDate: "2026-03-12" }), {
        booked: [],
        pool: [exp("e1")],
      }),
    ).toMatchObject({
      kind: "review",
      reason: "no_tax_id",
      candidates: [{ type: "expense", id: "e1" }],
    });
  });

  it("reviews series for a bare number against a numbered one, not against another series", () => {
    expect(
      decide(idn({ number: "12" }), {
        booked: [],
        pool: [exp("e1", { number: "TPY12", issueDate: "2026-02-08" })],
      }),
    ).toMatchObject({ kind: "review", reason: "series" });
    expect(
      decide(idn({ number: "12" }), {
        booked: [],
        pool: [exp("e1", { number: "TPY112" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("reviews series when the series ends in a digit, using the bare number", () => {
    expect(
      decide(idn({ number: "TDA115", bareNumber: "15" }), {
        booked: [],
        pool: [exp("e1", { number: "15" })],
      }),
    ).toMatchObject({ kind: "review", reason: "series" });
    expect(
      decide(idn({ number: "15" }), {
        booked: [],
        pool: [exp("e1", { number: "TDA115", bareNumber: "15" })],
      }),
    ).toMatchObject({ kind: "review", reason: "series" });
  });

  it("files two different numbers as new, with no suggestion", () => {
    expect(
      decide(idn({ amount: "50.00" }), {
        booked: [],
        pool: [exp("e1", { number: "TPY13", amount: "50.00" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("SC-4 files as new, with no suggestion, when the currency is the same and the amount differs", () => {
    expect(
      decide(idn({ number: "", issueDate: "2026-03-13", amount: "50.00" }), {
        booked: [],
        pool: [exp("e1", { number: "", amount: "124.00" })],
      }),
    ).toEqual({ kind: "new" });
    expect(
      decide(idn({ issueDate: "2026-03-13", amount: "50.00" }), {
        booked: [],
        pool: [exp("e1", { number: "", amount: "124.00" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("SC-4 keeps the suggestion across currencies, whatever the amounts", () => {
    expect(
      decide(
        idn({
          number: "",
          issueDate: "2026-03-13",
          currency: "USD",
          amount: "150.00",
        }),
        {
          booked: [],
          pool: [exp("e1", { number: "", currency: "EUR", amount: "124.00" })],
        },
      ),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
  });

  it("SC-4 suggests the expense that agrees, not a nearer one with another amount", () => {
    const same = { number: "", partyTaxId: "" };
    expect(
      decide(idn({ ...same, issueDate: "2026-03-13", amount: "50.00" }), {
        booked: [],
        pool: [
          exp("e1", { ...same, issueDate: "2026-03-10", amount: "50.00" }),
          exp("e2", { ...same, issueDate: "2026-03-12", amount: "99.00" }),
        ],
      }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e1" } });
  });

  it("suggests the nearest expense of the same supplier when the number is missing", () => {
    const same = { number: "", amount: "50.00", partyTaxId: "" };
    expect(
      decide(idn({ ...same, issueDate: "2026-03-13" }), {
        booked: [],
        pool: [
          exp("e1", { ...same, issueDate: "2026-03-10" }),
          exp("e2", { ...same, issueDate: "2026-03-12" }),
        ],
      }),
    ).toEqual({ kind: "new", suggestion: { expenseId: "e2" } });
  });

  it("files as new when the missing number is more than a week apart", () => {
    expect(
      decide(idn({ number: "", issueDate: "2026-03-20" }), {
        booked: [],
        pool: [exp("e1", { number: "" })],
      }),
    ).toEqual({ kind: "new" });
  });

  it("links a booked sibling with the same UID", () => {
    expect(
      decide(idn({ sourceUid: "uid-1" }), {
        booked: [exp("e9", { sourceUid: "uid-1" })],
        pool: [],
      }),
    ).toEqual(linkTo("e9", "uid"));
  });

  it("reviews source_differs when the same UID comes with another amount", () => {
    const d = decide(idn({ sourceUid: "uid-1", amount: "999.00" }), {
      booked: [exp("e9", { sourceUid: "uid-1" })],
      pool: [],
    });
    expect(d).toMatchObject({
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "expense", id: "e9" }],
    });
    expect(d).toHaveProperty("differences", [
      { field: "amount", ours: "124.00", theirs: "999.00" },
    ]);
  });

  it("reviews several when one UID is booked on two expenses", () => {
    expect(
      decide(idn({ sourceUid: "uid-1" }), {
        booked: [
          exp("e9", { sourceUid: "uid-1" }),
          exp("e10", { sourceUid: "uid-1" }),
        ],
        pool: [],
      }),
    ).toMatchObject({ kind: "review", reason: "several" });
  });

  it("links the sibling with equal values when one UID is booked at two amounts", () => {
    const booked = [
      exp("e9", { sourceUid: "uid-1", amount: "124.00" }),
      exp("e10", { sourceUid: "uid-1", amount: "186.00" }),
    ];
    expect(
      decide(idn({ sourceUid: "uid-1", amount: "186.00" }), {
        booked,
        pool: [],
      }),
    ).toEqual(linkTo("e10", "uid"));
  });

  it("reviews source_differs against one candidate when no sibling has equal values", () => {
    const d = decide(idn({ sourceUid: "uid-1", amount: "200.00" }), {
      booked: [
        exp("e9", { sourceUid: "uid-1", amount: "124.00" }),
        exp("e10", { sourceUid: "uid-1", amount: "186.00" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "expense" }],
    });
    expect(
      (d as { differences: unknown[] }).differences.length,
    ).toBeGreaterThan(0);
  });

  it("links a booked sibling with the same MARK", () => {
    expect(
      decide(idn({ sourceMark: "400001" }), {
        booked: [exp("e9", { sourceMark: "400001" })],
        pool: [],
      }),
    ).toEqual(linkTo("e9", "mark"));
  });

  it("links a waiting source record, but reviews one that needs a person", () => {
    expect(decide(idn(), { booked: [], pool: [src("s1")] })).toEqual({
      kind: "link",
      target: { type: "source", id: "s1" },
      via: "number_amount",
    });
    expect(
      decide(idn(), {
        booked: [],
        pool: [src("s1", { reviewReason: "base_differs" })],
      }),
    ).toMatchObject({
      kind: "review",
      reason: "needs_person",
      candidates: [{ type: "source", id: "s1" }],
    });
  });

  it("never links an arriving document that needs a person", () => {
    expect(
      decide(idn({ reviewReason: "extra_charges", amount: null }), {
        booked: [],
        pool: [exp("e1")],
      }),
    ).toMatchObject({
      kind: "review",
      reason: "needs_person",
      candidates: [{ type: "expense", id: "e1" }],
    });
  });

  it("reviews when any candidate of the target needs a person, not only the first", () => {
    expect(
      decide(idn({ sourceUid: "U1" }), {
        booked: [exp("e1", { sourceUid: "U1", reviewReason: "base_differs" })],
        pool: [exp("e1")],
      }),
    ).toMatchObject({ kind: "review", reason: "needs_person" });
  });

  it("matches only the same doc type", () => {
    const credit = idn({ docType: "credit_note" });
    expect(decide(credit, { booked: [], pool: [exp("e1")] })).toEqual({
      kind: "new",
    });
    expect(
      decide(credit, {
        booked: [],
        pool: [exp("e1", { docType: "credit_note" })],
      }),
    ).toEqual(linkTo("e1"));
  });

  it("ignores a candidate of the other direction", () => {
    expect(
      decide(idn(), { booked: [], pool: [exp("e1", { direction: "sale" })] }),
    ).toEqual({ kind: "new" });
  });

  it("links a pending item of the same batch", () => {
    expect(
      decide(idn(), {
        booked: [],
        pool: [{ target: { type: "pending", index: 0 }, identity: idn() }],
      }),
    ).toEqual({
      kind: "link",
      target: { type: "pending", index: 0 },
      via: "number_amount",
    });
  });
});

describe("decide: closest UID sibling (N1)", () => {
  const arriving = (amount: string | null) =>
    idn({ sourceUid: "U", amount, sourceMark: null });
  const sibling = (id: string, o: Partial<DocumentIdentity>) =>
    exp(id, { sourceUid: "U", ...o });

  it("N1-1 the smaller amount delta wins over the older one", () => {
    const d = decide(arriving("125.00"), {
      booked: [
        sibling("e1", { amount: "100.00" }),
        sibling("e2", { amount: "130.00" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "expense", id: "e2" }],
      differences: [{ field: "amount", ours: "130.00", theirs: "125.00" }],
    });
  });

  it("N1-2 equal deltas: the oldest wins", () => {
    const d = decide(arriving("125.00"), {
      booked: [
        sibling("e1", { amount: "100.00" }),
        sibling("e2", { amount: "150.00" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({ candidates: [{ type: "expense", id: "e1" }] });
  });

  it("N1-3 fewer differences win before the delta", () => {
    const d = decide(arriving("125.00"), {
      booked: [
        sibling("e1", { amount: "124.00", bookedVat: "30.00" }),
        sibling("e2", { amount: "165.00" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({ candidates: [{ type: "expense", id: "e2" }] });
  });

  it("N1-4 an unreadable amount: no amount difference, the oldest wins", () => {
    const d = decide(arriving(null), {
      booked: [
        sibling("e1", { amount: "100.00", bookedVat: "30.00" }),
        sibling("e2", { amount: "130.00", bookedVat: "30.00" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({ candidates: [{ type: "expense", id: "e1" }] });
  });
});

describe("decide: several carries each", () => {
  it("TX-3-1 byNumber: one entry per candidate with the differences", () => {
    const d = decide(idn({ amount: "130.00" }), {
      booked: [],
      pool: [exp("e1"), exp("e2", { amount: "120.00" })],
    });
    expect(d).toMatchObject({ kind: "review", reason: "several" });
    expect(d).toHaveProperty("each", [
      {
        target: { type: "expense", id: "e1" },
        differences: [{ field: "amount", ours: "124.00", theirs: "130.00" }],
      },
      {
        target: { type: "expense", id: "e2" },
        differences: [{ field: "amount", ours: "120.00", theirs: "130.00" }],
      },
    ]);
  });

  it("TX-3-2 bySourceId: one entry per candidate, empty differences", () => {
    const d = decide(idn({ sourceUid: "uid-1" }), {
      booked: [
        exp("e9", { sourceUid: "uid-1" }),
        exp("e10", { sourceUid: "uid-1" }),
      ],
      pool: [],
    });
    expect(d).toMatchObject({ kind: "review", reason: "several" });
    expect(d).toHaveProperty("each", [
      { target: { type: "expense", id: "e9" }, differences: [] },
      { target: { type: "expense", id: "e10" }, differences: [] },
    ]);
  });

  it("TX-3-3 a review that is not several has no each", () => {
    const d = decide(idn({ amount: "130.00" }), {
      booked: [],
      pool: [exp("e1")],
    });
    expect(d).toMatchObject({ kind: "review", reason: "values_differ" });
    expect(d).not.toHaveProperty("each");
  });
});
