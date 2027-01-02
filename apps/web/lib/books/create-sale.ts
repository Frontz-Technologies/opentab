import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { ReplayedDocumentError } from "./errors";
import { createDocument, createDocumentOnce, type NewDocument } from "./create";
import { setCreditLinks } from "./links";
import type { Totals } from "./totals";

/**
 * Runs in the caller's transaction: draft, links, issue. So a refused link or
 * issue leaves no row, no link and no number.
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
