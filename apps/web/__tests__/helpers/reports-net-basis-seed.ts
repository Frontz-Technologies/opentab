import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  expenses,
  expenseCategories,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";

export const ORG_A = "11111111-1111-4111-8111-111111111111";
export const ORG_B = "22222222-2222-4222-8222-222222222222";
export const APRIL_START = new Date("2026-04-01T00:00:00Z");
export const APRIL_END = new Date("2026-04-30T00:00:00Z");

export type SeedDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/**
 * Expected figures for the April 2026 seed below (EUR organisation).
 *
 * | Document                     | Net    | VAT   | Gross  | Status    |
 * | Invoice 1, 24%               | 1000   | 240   | 1240   | paid      |
 * | Invoice 2, 13%               | 500    | 65    | 565    | sent      |
 * | Invoice 3, 0%                | 200    | 0     | 200    | sent      |
 * | Invoice 4, USD at 0.92, 24%  | 92     | 22.08 | 114.08 | partial   |
 * | Invoice 5, 24%               | 300    | 72    | 372    | published |
 * | Credit note 1, 24%           | 100    | 24    | 124    | published |
 * | Expense 1, 24%               | 400    | 96    | 496    |           |
 * | Expense 2, 0%                | 100    | 0     | 100    |           |
 * | Expense 3, USD at 0.92, 24%  | 46     | 11.04 | 57.04  |           |
 * A draft (1240) and a cancelled invoice (800) count nowhere.
 */
export const EXPECTED = {
  revenue: 1992,
  invoiceCount: 5,
  expensesNet: 546,
  expensesGross: 653.04,
  expenseCount: 3,
  profitVatRegistered: 1446,
  marginVatRegistered: 72.6,
  profitNotRegistered: 1338.96,
  marginNotRegistered: 67.2,
  outstanding: 1251.08,
  outstandingCount: 4,
  /** What revenue was before this change: gross, published ignored. */
  oldRevenue: 1995.08,
} as const;

/** One organisation with the worked example, and a second with huge documents that must never show up. */
export async function seedNetBasisOrgs(
  db: SeedDb,
  { vatRegistered }: { vatRegistered: boolean | null },
) {
  await db.insert(organisations).values([
    {
      id: ORG_A,
      name: "Org A",
      slug: "org-a",
      defaultCurrency: "EUR",
      vatRegistered,
    },
    { id: ORG_B, name: "Org B", slug: "org-b", defaultCurrency: "EUR" },
  ]);
  const [x, y, z] = await db
    .insert(contacts)
    .values([
      { orgId: ORG_A, displayName: "Client X" },
      { orgId: ORG_A, displayName: "Client Y" },
      { orgId: ORG_B, displayName: "Client Z" },
    ])
    .returning();
  const [cat] = await db
    .insert(expenseCategories)
    .values({
      orgId: ORG_A,
      groupCode: "software",
      code: "saas",
      name: "Software",
    })
    .returning();

  let n = 0;
  const inv = (v: {
    contactId: string;
    contactName: string;
    status: number;
    total: string;
    tax: string;
    balance?: string;
    date?: string;
    currency?: string;
    rate?: string;
    orgId?: string;
  }) => {
    n += 1;
    return {
      orgId: v.orgId ?? ORG_A,
      contactId: v.contactId,
      contactName: v.contactName,
      invoiceNumber: `INV-${n}`,
      issueDate: v.date ?? "2026-04-10",
      dueDate: "2026-04-20",
      status: v.status,
      currencyCode: v.currency ?? "EUR",
      exchangeRate: v.rate ?? "1.000000",
      subtotal: (Number(v.total) - Number(v.tax)).toFixed(2),
      taxAmount: v.tax,
      total: v.total,
      balance: v.balance ?? v.total,
    };
  };
  const base = { contactId: x.id, contactName: "Client X" };
  const other = { contactId: y.id, contactName: "Client Y" };
  await db.insert(invoices).values([
    inv({
      ...base,
      status: S.PAID,
      total: "1240.00",
      tax: "240.00",
      balance: "0.00",
    }),
    inv({ ...base, status: S.SENT, total: "565.00", tax: "65.00" }),
    inv({ ...other, status: S.SENT, total: "200.00", tax: "0.00" }),
    inv({
      ...other,
      status: S.PARTIAL,
      total: "124.00",
      tax: "24.00",
      currency: "USD",
      rate: "0.920000",
    }),
    inv({ ...base, status: S.PUBLISHED, total: "372.00", tax: "72.00" }),
    inv({ ...base, status: S.DRAFT, total: "1240.00", tax: "240.00" }),
    inv({ ...base, status: S.CANCELLED, total: "800.00", tax: "0.00" }),
    inv({
      orgId: ORG_B,
      contactId: z.id,
      contactName: "Client Z",
      status: S.SENT,
      total: "99999.00",
      tax: "9999.00",
    }),
  ]);
  await db.insert(creditNotes).values({
    orgId: ORG_A,
    contactId: x.id,
    contactName: "Client X",
    creditNoteNumber: "CN-1",
    issueDate: "2026-04-12",
    status: CREDIT_NOTE_STATUS.PUBLISHED,
    subtotal: "100.00",
    taxAmount: "24.00",
    total: "124.00",
    reason: CREDIT_NOTE_REASON.RETURN,
  });

  const exp = (
    total: string,
    tax: string,
    extra: { currency?: string; rate?: string; orgId?: string } = {},
  ) => {
    n += 1;
    return {
      orgId: extra.orgId ?? ORG_A,
      categoryId: extra.orgId ? null : cat.id,
      expenseNumber: `EXP-${n}`,
      expenseDate: "2026-04-11",
      currencyCode: extra.currency ?? "EUR",
      exchangeRate: extra.rate ?? "1.000000",
      subtotal: (Number(total) - Number(tax)).toFixed(2),
      taxAmount: tax,
      total,
    };
  };
  await db
    .insert(expenses)
    .values([
      exp("496.00", "96.00"),
      exp("100.00", "0.00"),
      exp("62.00", "12.00", { currency: "USD", rate: "0.920000" }),
      exp("77777.00", "7777.00", { orgId: ORG_B }),
    ]);
  return { contactX: x.id, contactY: y.id };
}
