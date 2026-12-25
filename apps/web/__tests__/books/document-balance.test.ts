import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks, documents } from "@opentab/db/schema";
import {
  allowedActionsFor,
  openBalance,
  openBalanceSql,
  paymentState,
} from "@/lib/books";
import { creditedAmount } from "@/lib/books/credits";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

const money = (cents: number) => (cents / 100).toFixed(2);

const scenario = fc.integer({ min: 0, max: 100000 }).chain((payable) =>
  fc.record({
    payable: fc.constant(payable),
    paid: fc.integer({ min: 0, max: payable }),
    credits: fc.array(
      fc.record({
        amount: fc.option(fc.integer({ min: 1, max: 150000 }), {
          nil: null,
        }),
        issued: fc.boolean(),
      }),
      { maxLength: 3 },
    ),
  }),
);

describe("open balance, SQL and TypeScript", () => {
  it("agree for any payable, paid and credit links", async () => {
    const org = await createOrg(db);
    const cases = fc.sample(scenario, { numRuns: 60, seed: 817 });
    const expected = new Map<string, string>();
    for (const c of cases) {
      const invoice = await createDocument(db, org, "invoice", {
        payable: money(c.payable),
        paidTotal: money(c.paid),
      });
      const credits: (string | null)[] = [];
      for (const credit of c.credits) {
        const note = await createDocument(db, org, "credit_note", {
          payable: "5000.00",
          status: credit.issued ? "issued" : "draft",
        });
        await db.insert(documentLinks).values({
          orgId: org,
          fromDocumentId: note,
          toDocumentId: invoice,
          type: "credits",
          amount: credit.amount === null ? null : money(credit.amount),
        });
        if (credit.issued)
          credits.push(credit.amount === null ? null : money(credit.amount));
      }
      const input = {
        payableTotal: money(c.payable),
        paidTotal: money(c.paid),
      };
      const stored = await creditedAmount(db as never, org, invoice);
      expect(openBalance({ ...input, credits: [stored] })).toBe(
        openBalance({ ...input, credits }),
      );
      expected.set(
        invoice,
        openBalance({
          payableTotal: money(c.payable),
          paidTotal: money(c.paid),
          credits,
        }),
      );
    }
    const rows = await db
      .select({ id: documents.id, open: sql<string>`${openBalanceSql()}` })
      .from(documents)
      .where(eq(documents.orgId, org));
    const byId = new Map(rows.map((r) => [r.id, r.open]));
    for (const [id, open] of expected) expect(byId.get(id)).toBe(open);
  });
});

describe("a credit within 0.05 of the payable total settles the document", () => {
  const open = (payableTotal: string, paidTotal: string, credits: string[]) =>
    openBalance({ payableTotal, paidTotal, credits });

  it("124.00 with a credit of 123.98 leaves 0.00; 123.94 leaves 0.06", () => {
    expect(open("124.00", "0.00", ["123.98"])).toBe("0.00");
    expect(open("124.00", "0.00", ["123.95"])).toBe("0.00");
    expect(open("124.00", "0.00", ["123.94"])).toBe("0.06");
  });

  it("two credits add up: 60.00 and 63.98 on 124.00 leave 0.00", () => {
    expect(open("124.00", "0.00", ["60.00", "63.98"])).toBe("0.00");
  });

  it("a payment of 99.97 on 100.00 leaves 0.03; a credit of 49.97 beside a payment of 50.00 leaves 0.03", () => {
    expect(open("100.00", "99.97", [])).toBe("0.03");
    expect(open("100.00", "50.00", ["49.97"])).toBe("0.03");
  });

  it("an invoice of 0.04 with no credit is open, not settled", () => {
    expect(open("0.04", "0.00", [])).toBe("0.04");
    expect(open("0.04", "0.00", [null as never])).toBe("0.04");
  });

  it("SQL says the same for each case", async () => {
    const org = await createOrg(db);
    const cases: [string, string, string[], string][] = [
      ["124.00", "0.00", ["123.98"], "0.00"],
      ["124.00", "0.00", ["123.94"], "0.06"],
      ["100.00", "99.97", [], "0.03"],
      ["100.00", "50.00", ["49.97"], "0.03"],
      ["0.04", "0.00", [], "0.04"],
    ];
    for (const [payable, paid, credits, want] of cases) {
      const invoice = await createDocument(db, org, "invoice", {
        payable,
        paidTotal: paid,
      });
      for (const amount of credits) {
        const note = await createDocument(db, org, "credit_note", {
          payable: "5000.00",
        });
        await db.insert(documentLinks).values({
          orgId: org,
          fromDocumentId: note,
          toDocumentId: invoice,
          type: "credits",
          amount,
        });
      }
      const [row] = await db
        .select({ open: sql<string>`${openBalanceSql()}` })
        .from(documents)
        .where(eq(documents.id, invoice));
      expect(row.open).toBe(want);
    }
  });
});

describe("paymentState", () => {
  const state = (
    payableTotal: string,
    paidTotal: string,
    openBalance: string,
    credited = "0.00",
  ) => paymentState({ payableTotal, paidTotal, openBalance, credited });

  it("is paid, partly_paid or unpaid", () => {
    expect(state("10.00", "10.00", "0.00")).toBe("paid");
    expect(state("10.00", "4.00", "6.00")).toBe("partly_paid");
    expect(state("10.00", "0.00", "10.00")).toBe("unpaid");
  });

  it("is credited when a credit settled it and nothing was paid", () => {
    expect(state("100.00", "0.00", "0.00", "100.00")).toBe("credited");
    expect(state("100.00", "0.00", "0.03", "99.97")).toBe("unpaid");
  });

  it("is paid, not credited, when a payment helped to settle it", () => {
    expect(state("100.00", "60.00", "0.00", "40.00")).toBe("paid");
  });

  it("is nothing_due for a zero total, never paid", () => {
    expect(state("0.00", "0.00", "0.00")).toBe("nothing_due");
  });

  it("needs a paid amount to be paid", () => {
    expect(state("10.00", "0.00", "0.00")).not.toBe("paid");
  });
});

describe("allowedActionsFor reads the same open balance", () => {
  const actionsAfterCredit = async (credit: string) => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const note = await createDocument(db, org, "credit_note", {
      payable: credit,
    });
    await db.insert(documentLinks).values({
      orgId: org,
      fromDocumentId: note,
      toDocumentId: invoice,
      type: "credits",
      amount: credit,
    });
    const [row] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice));
    return asApp(db, org, (tx) => allowedActionsFor(tx, row));
  };

  it("drops record_payment after a credit of 99.97 on 100.00: within 0.05 it is credited", async () => {
    expect(await actionsAfterCredit("99.97")).not.toContain("record_payment");
  });

  it("keeps record_payment after a credit of 99.94 on 100.00: 0.06 is open", async () => {
    expect(await actionsAfterCredit("99.94")).toContain("record_payment");
  });

  it("keeps record_payment after a payment of 99.97 on 100.00: the tolerance is for credits", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice", {
      paidTotal: "99.97",
    });
    const [row] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice));
    expect(await asApp(db, org, (tx) => allowedActionsFor(tx, row))).toContain(
      "record_payment",
    );
  });

  it("drops record_payment once the credit covers the invoice", async () => {
    expect(await actionsAfterCredit("100.00")).not.toContain("record_payment");
  });
});
