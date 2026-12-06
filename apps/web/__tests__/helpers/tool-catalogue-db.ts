import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  INVOICE_STATUS,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { buildToolContext } from "@/lib/tool-catalogue";

export const ORG_A = "11111111-1111-4111-8111-111111111111";
export const ORG_B = "22222222-2222-4222-8222-222222222222";

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

/** PGlite database with two organisations (A and B), both in EUR. */
export async function setupToolDb() {
  const { db, teardown } = await createTestDb();
  await db.insert(organisations).values([
    { id: ORG_A, name: "Org A", slug: "org-a", defaultCurrency: "EUR" },
    { id: ORG_B, name: "Org B", slug: "org-b", defaultCurrency: "EUR" },
  ]);
  return { db, teardown };
}

export function ctxFor(
  db: TestDb,
  orgId: string,
  now = "2026-07-15T12:00:00Z",
  timeZone = "UTC",
) {
  return buildToolContext({
    userId: "33333333-3333-4333-8333-333333333333",
    locale: "en",
    orgId,
    countryCode: "GR",
    baseCurrency: "EUR",
    role: "owner",
    timeZone,
    now: () => new Date(now),
    db: db as unknown as Db,
  });
}

export async function addContact(db: TestDb, orgId: string, name: string) {
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: name })
    .returning();
  return c.id;
}

let seq = 0;

/** Invoice with gross `total`; `balance` defaults to the total. */
export async function addInvoice(
  db: TestDb,
  v: {
    orgId: string;
    contactId: string;
    contactName?: string;
    issueDate: string;
    status: number;
    total: string;
    subtotal?: string;
    taxAmount?: string;
    balance?: string;
    dueDate?: string | null;
    currencyCode?: string;
    exchangeRate?: string;
  },
) {
  seq += 1;
  const [row] = await db
    .insert(invoices)
    .values({
      orgId: v.orgId,
      contactId: v.contactId,
      contactName: v.contactName ?? "Client",
      invoiceNumber: `T-${seq}`,
      issueDate: v.issueDate,
      dueDate: v.dueDate ?? null,
      status: v.status,
      currencyCode: v.currencyCode ?? "EUR",
      exchangeRate: v.exchangeRate ?? "1.000000",
      subtotal: v.subtotal ?? v.total,
      taxAmount: v.taxAmount ?? "0.00",
      total: v.total,
      balance: v.balance ?? v.total,
    })
    .returning();
  return row.id;
}

export async function addCreditNote(
  db: TestDb,
  v: {
    orgId: string;
    contactId: string;
    issueDate: string;
    status: number;
    total: string;
    taxAmount?: string;
    contactName?: string;
  },
) {
  seq += 1;
  await db.insert(creditNotes).values({
    orgId: v.orgId,
    contactId: v.contactId,
    contactName: v.contactName ?? "Client",
    creditNoteNumber: `CN-T-${seq}`,
    issueDate: v.issueDate,
    status: v.status,
    subtotal: v.total,
    taxAmount: v.taxAmount ?? "0.00",
    total: v.total,
    reason: CREDIT_NOTE_REASON.RETURN,
  });
}

export { INVOICE_STATUS, CREDIT_NOTE_STATUS };
