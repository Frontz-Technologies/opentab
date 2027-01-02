import { randomUUID } from "node:crypto";
import {
  contacts,
  documentLines,
  documents,
  fiscalPeriods,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { TestDatabase } from "@opentab/db/test-utils";
import { eq, sql } from "drizzle-orm";
import { updateBill, updateDocument, numberColumns } from "@/lib/books";
import { testOrg } from "@opentab/db/test-utils";

/** Runs `fn` in one transaction as opentab_app inside the organisation, like a request does. */
export function asApp<T>(
  db: TestDatabase,
  orgId: string,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${orgId}, true), set_config('app.user_id', '', true)`,
    );
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx as unknown as Db);
  });
}

export async function createOrg(db: TestDatabase): Promise<string> {
  const id = randomUUID();
  await db
    .insert(organisations)
    .values(
      testOrg({ id, name: "Org", slug: `o-${id}`, defaultCurrency: "EUR" }),
    );
  return id;
}

const shared = new Map<string, string>();

/** The organisation's one default client: a credit note and its invoice belong to one client unless a test says otherwise. */
async function clientOf(db: TestDatabase, orgId: string): Promise<string> {
  const known = shared.get(orgId);
  if (known) return known;
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  shared.set(orgId, contact.id);
  return contact.id;
}

/** A draft invoice (sale, EUR, no lines) in the organisation. */
export async function createDraftInvoice(
  db: TestDatabase,
  orgId: string,
  over: Partial<typeof documents.$inferInsert> = {},
): Promise<string> {
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "opentab",
      status: "draft",
      contactId: await clientOf(db, orgId),
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
      ...over,
      ...(over.number !== undefined && numberColumns(over.number)),
    })
    .returning();
  return doc.id;
}

export async function closePeriod(
  db: TestDatabase,
  orgId: string,
  startsOn: string,
  endsOn: string,
  closed = true,
): Promise<void> {
  await db.insert(fiscalPeriods).values({
    orgId,
    startsOn,
    endsOn,
    closedAt: new Date(),
    reopenedAt: closed ? null : new Date(),
  });
}

type Kind =
  | "invoice"
  | "credit_note"
  | "debit_note"
  | "quote"
  | "bill"
  | "supplier_credit";

/** A document of the kind with a unique number and a payable total (net = payable, no VAT). */
export async function createDocument(
  db: TestDatabase,
  orgId: string,
  kind: Kind,
  over: Partial<typeof documents.$inferInsert> & { payable?: string } = {},
): Promise<string> {
  const { payable = "100.00", ...rest } = over;
  const purchase = kind === "bill" || kind === "supplier_credit";
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind,
      direction: purchase ? "purchase" : "sale",
      typeCode: {
        invoice: "380",
        credit_note: "381",
        debit_note: "383",
        bill: "380",
        supplier_credit: "381",
        quote: null,
      }[kind],
      origin: "manual",
      issuer: purchase ? "external" : "opentab",
      status: purchase ? "booked" : kind === "quote" ? "draft" : "issued",
      ...numberColumns(`N-${randomUUID().slice(0, 8)}`),
      contactId: await clientOf(db, orgId),
      reason: kind === "credit_note" ? "return" : null,
      validUntil: kind === "quote" ? "2026-12-31" : null,
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
      lineNetTotal: payable,
      taxExclusiveTotal: payable,
      taxInclusiveTotal: payable,
      payableTotal: payable,
      ...rest,
      ...(rest.number !== undefined && numberColumns(rest.number)),
    })
    .returning();
  return doc.id;
}

export async function createContact(
  db: TestDatabase,
  orgId: string,
): Promise<string> {
  return clientOf(db, orgId);
}

/** One 10.00 line, so a draft can be issued. */
export async function addLine(
  db: TestDatabase,
  orgId: string,
  documentId: string,
): Promise<void> {
  await db.insert(documentLines).values({
    orgId,
    documentId,
    position: 1,
    name: "Line",
    quantity: "1",
    unitPrice: "10",
    netAmount: "10.00",
  });
}

/**
 * An edit as the app makes it: a bill's amounts change only with its payment
 * (updateBill), every other kind goes through updateDocument.
 */
export async function editDocument(
  tx: Db,
  input: Parameters<typeof updateDocument>[1],
) {
  const [doc] = await tx
    .select({ kind: documents.kind })
    .from(documents)
    .where(eq(documents.id, input.documentId));
  return doc?.kind === "bill"
    ? updateBill(tx, input)
    : updateDocument(tx, input);
}
