import { and, asc, eq, inArray } from "drizzle-orm";
import { documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  DocumentNotFoundError,
  InvalidContentError,
  InvalidTransitionError,
} from "./errors";
import type { Kind } from "./kinds";
import { Money } from "./money";
import { resolveAction, type DocState } from "./transitions";

/** Locks the document row until the transaction ends; every writer starts here. */
export async function lockDocument(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<Document> {
  return (await lockDocuments(db, orgId, [documentId]))[0];
}

/**
 * Locks several documents in one statement, ordered by id, so two writers that
 * need the same documents take them in the same order. Returns them in the
 * order asked; any that is missing (or another organisation's) is not found.
 */
export async function lockDocuments(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Document[]> {
  const unique = [...new Set(ids)];
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, unique)))
    .orderBy(asc(documents.id))
    .for("update");
  if (rows.length !== unique.length) throw new DocumentNotFoundError();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)!);
}

/** The action map's view of a row (credits are not counted in the open balance here). */
function stateOf(row: Document): DocState {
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
  if (!result.ok) {
    throw new InvalidTransitionError(
      action,
      result.allowed,
      row.kind,
      row.status,
    );
  }
  return result.to;
}

/** A draft can only be issued with something on it. */
export function assertHasLines(count: number): void {
  if (count === 0) {
    throw new InvalidContentError(
      "empty_document",
      "A document with no lines cannot be issued",
    );
  }
}
