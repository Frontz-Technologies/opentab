import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { ReplayedDocumentError } from "./errors";
import { createDocument, createDocumentOnce, type NewDocument } from "./create";
import { setCreditLinks } from "./links";
import type { Totals } from "./totals";

/**
 * A sale document made in one go: the draft, then the credit links, then
 * (when `issue`) the issue, in the caller's transaction and in this order, so
 * a refused link or issue leaves no row, no link and no number. A document
 * with an import key that already exists is returned as it is stored
 * (`created: false`) and nothing is linked or issued again; but a stored
 * draft is never answered to a call that issues, nor a deleted document to any
 * call: the caller is told which document it is and in which state.
 */
export async function createSale(
  db: Db,
  input: {
    document: NewDocument;
    credits?: { toDocumentId: string; amount?: string | null }[];
    issue: boolean;
    now?: Date;
  },
): Promise<{
  id: string;
  number: string | null;
  totals: Totals;
  created: boolean;
}> {
  const { document } = input;
  const key = document.importIdempotencyKey;
  const made = key
    ? await createDocumentOnce(db, { ...document, importIdempotencyKey: key })
    : { ...(await createDocument(db, document)), created: true };
  const { orgId } = document;
  if (!made.created) {
    const [stored] = await db
      .select({ status: documents.status, deletedAt: documents.deletedAt })
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, made.id)));
    if (stored.deletedAt) throw new ReplayedDocumentError(made.id, "deleted");
    if (input.issue && stored.status === "draft") {
      throw new ReplayedDocumentError(made.id, "draft");
    }
    return made;
  }
  if (input.credits?.length) {
    await setCreditLinks(db, {
      orgId,
      creditId: made.id,
      links: input.credits,
    });
  }
  if (!input.issue) return made;
  const issued = await applyTransition(db, {
    orgId,
    documentId: made.id,
    action: "issue",
    now: input.now,
  });
  return { ...made, number: issued.number };
}
