import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks, documents } from "@opentab/db/schema";
import { openBalance, openBalanceSql, paymentState } from "@/lib/books";
import { creditedAmount } from "@/lib/books/credits";
import { createDocument, createOrg } from "./writer-fixtures";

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
  it("is paid, partly_paid or unpaid", () => {
    expect(
      paymentState({
        payableTotal: "10.00",
        paidTotal: "10.00",
        openBalance: "0.00",
      }),
    ).toBe("paid");
    expect(
      paymentState({
        payableTotal: "10.00",
        paidTotal: "4.00",
        openBalance: "6.00",
      }),
    ).toBe("partly_paid");
    expect(
      paymentState({
        payableTotal: "10.00",
        paidTotal: "0.00",
        openBalance: "10.00",
      }),
    ).toBe("unpaid");
    expect(
      paymentState({
        payableTotal: "0.00",
        paidTotal: "0.00",
        openBalance: "0.00",
      }),
    ).toBe("unpaid");
  });
});
