import { and, eq } from "drizzle-orm";
import { documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DocumentNotFoundError, InvalidTransitionError } from "./errors";
import type { Kind } from "./kinds";
import { Money } from "./money";
import { resolveAction, type DocState } from "./transitions";

/** Locks the document row until the transaction ends; every writer starts here. */
export async function lockDocument(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<Document> {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)))
    .for("update");
  if (!row) throw new DocumentNotFoundError();
  return row;
}

/**
 * The action map's view of a row. Open balance here ignores credits: only
 * record_payment reads it, and that act is not decided in these writers.
 */
export function stateOf(row: Document): DocState {
  return {
    kind: row.kind as Kind,
    status: row.status,
    issuer: row.issuer as DocState["issuer"],
    paidTotal: row.paidTotal,
    openBalance: new Money(row.payableTotal).minus(row.paidTotal).toFixed(2),
    deletedAt: row.deletedAt,
  };
}

/** The status the action leads to (null: unchanged), or InvalidTransitionError. */
export function requireAction(row: Document, action: string): string | null {
  const result = resolveAction(stateOf(row), action);
  if (!result.ok) throw new InvalidTransitionError(action, result.allowed);
  return result.to;
}
