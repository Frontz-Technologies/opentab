import { and, eq } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { identityOfBill } from "./bill-candidates";
import { reconcileDocument } from "./reconcile";
import { raiseSuggestion } from "./suggest";

/**
 * A typed bill that may be one the user already has gets the card that mail and
 * sync give: "Possibly the same as". Call after its insert, in the
 * organisation's scope. An exact match raises none: the form asks first.
 */
export async function raiseTypedSuggestion(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  const [row] = await db
    .select({ bill: documents, countryCode: organisations.countryCode })
    .from(documents)
    .innerJoin(organisations, eq(organisations.id, documents.orgId))
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)));
  if (!row) return;
  const identity = identityOfBill(row.bill, row.countryCode);
  const decision = await reconcileDocument(db, orgId, identity, {
    except: documentId,
  });
  if (decision.kind !== "new" || !decision.suggestion) return;
  const { expenseId, document } = decision.suggestion;
  await db.transaction((tx) =>
    raiseSuggestion(
      tx,
      orgId,
      { rowId: null, amount: identity.amount ?? "0" },
      documentId,
      expenseId,
      document,
    ),
  );
}
