import { inboxItems, type InboxItem } from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { identityFromFields } from "@/lib/inbox/identity";
import { seedFile } from "./documents-fixtures";

/** What the arriving purchase document says; the base bill agrees with it. */
export const ARRIVING = identityFromFields({
  direction: "purchase",
  partyTaxId: "123456789",
  partyName: "Supplier SA",
  number: "INV-77",
  issueDate: "2026-03-10",
  currency: "EUR",
  amount: "100.00",
  bookedVat: "0.00",
});

/** Header values of a bill that agrees with `ARRIVING`. */
export const BASE_BILL = {
  counterpartyTaxId: "123456789",
  counterpartyName: "Supplier SA",
  number: "INV-77",
  issueDate: "2026-03-10",
} as const;

/** Bills that must not be an exact match for `ARRIVING`. */
export const NOT_A_CANDIDATE: Array<{
  name: string;
  seed: Partial<{
    status: string;
    kind: "bill" | "supplier_credit";
    currencyCode: string;
    payableTotal: string;
    issueDate: string;
    counterpartyTaxId: string;
  }>;
}> = [
  { name: "void status", seed: { status: "void" } },
  { name: "wrong kind", seed: { kind: "supplier_credit" } },
  { name: "other currency", seed: { currencyCode: "USD" } },
  { name: "amount one cent off", seed: { payableTotal: "100.01" } },
  { name: "amount 99.99", seed: { payableTotal: "99.99" } },
  { name: "date 100 days earlier", seed: { issueDate: "2025-12-01" } },
  { name: "other tax id", seed: { counterpartyTaxId: "987654321" } },
];

let n = 0;
/** A stored purchase record waiting for a document, with a small stored file. */
export async function storedRecord(
  db: TestDatabase,
  orgId: string,
  over: Partial<typeof inboxItems.$inferInsert> = {},
): Promise<InboxItem> {
  n += 1;
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId,
      direction: "purchase",
      kind: over.direction === "sale" ? "invoice" : "bill",
      source: "mydata_received",
      externalRef: `BM-${n}-${orgId.slice(0, 6)}`,
      counterpartyTaxId: "123456789",
      amount: "100.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "INV-77",
      documentNumberNormalized: "INV77",
      // Only when the caller names none: no file without an item.
      fileId:
        over.fileId ??
        (await seedFile(db, orgId, { originalName: "inv.pdf" })).id,
      ...over,
    })
    .returning();
  return row;
}
