import {
  createDocumentOnce,
  lockPeriods,
  orgCurrencyOf,
  recordAutomaticPayment,
  type NewDocument,
} from "@/lib/books";
import { sourceContactId, type SourceParty } from "@/lib/contacts";
import type { Db } from "@opentab/db";
import {
  INBOX_ITEM_LINK_METHOD,
  type InboxItem,
  type InboxItemSource,
} from "@opentab/db/schema";
import { companyToday } from "./company-day";
import { linkRowToSaleDocument } from "./link";
import { linkCredit, parentsOfReferences } from "./source-credits";

/** What a provider reads in a stored record about its sale: plain data. */
export interface SourceSale {
  document: Omit<NewDocument, "orgId" | "contactId"> & {
    kind: "invoice" | "credit_note";
    importIdempotencyKey: string;
  };
  /** Null: the sale names nobody. */
  client: SourceParty | null;
  paidOnSpot: boolean;
  /** References of the source to the invoices a credit note lowers. */
  credits: string[];
}

export class SourceSaleError extends Error {
  constructor(readonly code: "org_currency" | "link_failed") {
    super(code);
    this.name = "SourceSaleError";
  }
}

/**
 * The one write of a sale read from a source, all or nothing; the same key pays nothing twice.
 * The caller holds the organisation's turn. The books' refusals throw.
 */
export async function writeSourceSale(
  db: Db,
  orgId: string,
  row: Pick<InboxItem, "id" | "source">,
  sale: SourceSale,
): Promise<{ documentId: string }> {
  const { document, credits } = sale;
  const { kind } = document;
  if ((await orgCurrencyOf(db, orgId)) !== document.currencyCode) {
    throw new SourceSaleError("org_currency");
  }
  return db.transaction(async (tx) => {
    await lockPeriods(tx, orgId, "shared");
    const contactId = await sourceContactId(tx, orgId, "client", sale.client);
    const made = await createDocumentOnce(tx, {
      ...document,
      orgId,
      contactId,
    });
    if (made.created && sale.paidOnSpot) {
      await recordAutomaticPayment(tx, {
        orgId,
        documentId: made.id,
        paid: { origin: "record", today: await companyToday(tx, orgId) },
      });
    }
    if (kind === "credit_note" && made.created) {
      await linkCredit(
        tx,
        orgId,
        { id: made.id, payableTotal: made.totals.payableTotal },
        await parentsOfReferences(
          tx,
          orgId,
          kind,
          row.source as InboxItemSource,
          credits,
        ),
        new Set(credits).size,
      );
    }
    const linked = await linkRowToSaleDocument(tx, orgId, {
      kind,
      rowId: row.id,
      documentId: made.id,
      method: INBOX_ITEM_LINK_METHOD.NEW,
    });
    if (linked !== "linked") throw new SourceSaleError("link_failed");
    return { documentId: made.id };
  });
}
