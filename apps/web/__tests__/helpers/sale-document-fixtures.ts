import { contacts, documents } from "@opentab/db/schema";
import { numberColumns } from "@/lib/books";
import type { TestDatabase } from "@opentab/db/test-utils";

/** A sale in `document` with the defaults of `seedInvoice`: number "A 0040", client 987654321, 124.00 with VAT 24.00. */
export async function seedSaleDocument(
  db: TestDatabase,
  orgId: string,
  over: Partial<typeof documents.$inferInsert> & {
    kind?: "invoice" | "credit_note" | "debit_note";
  } = {},
): Promise<string> {
  const { kind = "invoice", ...rest } = over;
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Fictional Client" })
    .returning();
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind,
      direction: "sale",
      typeCode: { invoice: "380", credit_note: "381", debit_note: "383" }[kind],
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      ...numberColumns("A 0040"),
      contactId: contact.id,
      counterpartyName: "Fictional Client",
      counterpartyTaxId: "987654321",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
      ...(kind === "credit_note" ? { reason: "correction" } : {}),
      ...rest,
      ...(rest.number !== undefined && numberColumns(rest.number)),
    })
    .returning({ id: documents.id });
  return doc.id;
}
