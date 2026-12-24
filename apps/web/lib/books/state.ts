import { and, asc, eq, inArray } from "drizzle-orm";
import { documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { creditedAmount } from "./credits";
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

/** The action map's view of a row, with what credits took off the balance. */
async function stateOf(db: Db, row: Document): Promise<DocState> {
  const credited = await creditedAmount(db, row.orgId, row.id);
  return {
    kind: row.kind as Kind,
    status: row.status,
    issuer: row.issuer as DocState["issuer"],
    paidTotal: row.paidTotal,
    openBalance: new Money(credited).gte(
      new Money(row.payableTotal).minus("0.05"),
    )
      ? "0.00"
      : Money.max(
          new Money(row.payableTotal).minus(row.paidTotal).minus(credited),
          0,
        ).toFixed(2),
    deletedAt: row.deletedAt,
  };
}

/** The status the action leads to (null: unchanged), or InvalidTransitionError. */
export async function requireAction(
  db: Db,
  row: Document,
  action: string,
): Promise<string | null> {
  const result = resolveAction(await stateOf(db, row), action);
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
