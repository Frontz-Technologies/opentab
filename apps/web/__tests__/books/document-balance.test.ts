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

  it("keeps record_payment while 0.03 is open after a credit of 99.97", async () => {
    expect(await actionsAfterCredit("99.97")).toContain("record_payment");
  });

  it("drops record_payment once the credit covers the invoice", async () => {
    expect(await actionsAfterCredit("100.00")).not.toContain("record_payment");
  });
});
