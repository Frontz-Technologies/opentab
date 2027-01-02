/**
 * Ties the report basis to the SQL: one organisation per kind and status holds one
 * document, and what the queries count must be what the basis names.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documentLines,
  documentLineTaxes,
  documents,
  organisations,
} from "@opentab/db/schema";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import {
  DIRECTION,
  KIND_STATUSES,
  KINDS,
  type Kind,
  numberColumns,
} from "@/lib/books";
import {
  expenseBasis,
  OUTSTANDING_BASIS,
  REVENUE_BASIS,
  VAT_BASIS,
  type ReportBasis,
} from "@/lib/reports/basis";
import {
  getExpenseTotal,
  getInputVat,
  getOutputVat,
  getOutstanding,
  getRevenue,
} from "@/lib/reports/queries";

const TYPE: Record<Kind, string | null> = {
  invoice: "380",
  credit_note: "381",
  debit_note: "383",
  proforma: "325",
  quote: null,
  bill: "380",
  supplier_credit: "381",
};
const DUE: readonly Kind[] = ["invoice", "debit_note", "bill"];
const MARCH = [new Date("2026-03-01"), new Date("2026-03-31")] as const;
const MAY = [new Date("2026-05-01"), new Date("2026-05-31")] as const;
const cases = KINDS.flatMap((kind) =>
  KIND_STATUSES[kind].map((status) => ({ kind, status })),
);

let db: TestDatabase;
let teardown: () => Promise<void>;
const orgs = new Map<string, string>();
const orgOf = (kind: Kind, status: string) => orgs.get(`${kind} ${status}`)!;

/** Issued in March and, where the kind has one, due in May. */
async function seed(kind: Kind, status: string) {
  const orgId = randomUUID();
  await db
    .insert(organisations)
    .values(testOrg({ id: orgId, name: "Org", slug: `o-${orgId}` }));
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind,
      status,
      direction: DIRECTION[kind],
      typeCode: TYPE[kind],
      origin: "integration",
      integration: "mydata",
      issuer: "external",
      ...numberColumns("N-1"),
      reason: kind === "credit_note" ? "return" : null,
      validUntil: kind === "quote" ? "2026-05-10" : null,
      issueDate: "2026-03-10",
      dueDate: DUE.includes(kind) ? "2026-05-10" : null,
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
    })
    .returning();
  const [line] = await db
    .insert(documentLines)
    .values({
      orgId,
      documentId: doc.id,
      position: 1,
      name: "L",
      quantity: "1",
      unitPrice: "100.00",
      netAmount: "100.00",
    })
    .returning();
  await db.insert(documentLineTaxes).values({
    orgId,
    documentId: doc.id,
    lineId: line.id,
    taxType: "vat",
    categoryCode: "S",
    rate: "24.0000",
    baseAmount: "100.00",
    amount: "24.00",
  });
  orgs.set(`${kind} ${status}`, orgId);
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  for (const c of cases) await seed(c.kind, c.status);
}, 60_000);
afterAll(async () => {
  await teardown();
});

const names = (basis: ReportBasis, kind: Kind, status: string) =>
  basis.kinds.includes(kind) && basis.statuses.includes(status);

describe("the report basis and the SQL agree", () => {
  it.each(cases)("$kind $status", async ({ kind, status }) => {
    const org = orgOf(kind, status);
    const vat = [
      ...(await getOutputVat(org, ...MARCH, db)),
      ...(await getInputVat(org, ...MARCH, db)),
    ];
    expect({
      revenue: (await getRevenue(org, ...MARCH, db)).total !== 0,
      expenses: (await getExpenseTotal(org, ...MARCH, db)).total !== 0,
      outstanding:
        (await getOutstanding(org, db, { today: "2026-12-31" })).count > 0,
      vat: vat.some((row) => row.vatAmount !== 0),
    }).toEqual({
      revenue: names(REVENUE_BASIS, kind, status),
      expenses: names(expenseBasis(false), kind, status),
      outstanding: names(OUTSTANDING_BASIS, kind, status),
      vat: names(VAT_BASIS, kind, status),
    });
  });

  it("dates revenue by issue date and lateness by due date", async () => {
    const org = orgOf("invoice", "issued");
    expect(REVENUE_BASIS.dateField).toBe("issue_date");
    expect((await getRevenue(org, ...MAY, db)).total).toBe(0);
    expect(OUTSTANDING_BASIS.dateField).toBe("due_date");
    const late = async (today: string) =>
      (await getOutstanding(org, db, { today })).overdueCount;
    expect(await late("2026-05-10")).toBe(0);
    expect(await late("2026-05-11")).toBe(1);
  });
});
