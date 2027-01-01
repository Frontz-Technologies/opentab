import { and, asc, eq, inArray } from "drizzle-orm";
import {
  documentLinks,
  documents,
  payments,
  type Document,
  type Payment,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { hasCreditSql, openBalance } from "./balance";
import { creditedAmount } from "./credits";
import {
  DocumentNotFoundError,
  InvalidContentError,
  InvalidTransitionError,
} from "./errors";
import type { Kind } from "./kinds";
import { lockPeriods } from "./period";
import { allowedActions, resolveAction, type DocState } from "./transitions";

/** Locks the document row until the transaction ends; every writer starts here. */
export async function lockDocument(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<Document> {
  return (await lockDocuments(db, orgId, [documentId]))[0];
}

/** Payment rows in id order, before any document; the period lock comes first. */
export async function lockPayments(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Payment[]> {
  await lockPeriods(db, orgId, "shared");
  return db
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), inArray(payments.id, ids)))
    .orderBy(asc(payments.id))
    .for("update");
}

/**
 * Locks the documents that exist in this organisation, in id order, so writers
 * never wait in a circle. The period lock comes first: a close queues behind it.
 */
export async function lockExistingDocuments(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Document[]> {
  await lockPeriods(db, orgId, "shared");
  return db
    .select()
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), inArray(documents.id, [...new Set(ids)])),
    )
    .orderBy(asc(documents.id))
    .for("update");
}

/** As above, in the order asked; one that is missing is not found. */
export async function lockDocuments(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Document[]> {
  const rows = await lockExistingDocuments(db, orgId, ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (byId.size !== new Set(ids).size) throw new DocumentNotFoundError();
  return ids.map((id) => byId.get(id)!);
}

async function linkTargets(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<string[]> {
  const rows = await db
    .select({ to: documentLinks.toDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, documentId),
      ),
    );
  return rows.map((r) => r.to);
}

/**
 * Locks a document together with every document it links to (credits, debits,
 * conversions) and the `more` the caller is about to link, in ONE statement
 * ordered by id: two writers over the same documents take them in the same
 * order, whatever order their links were written in. Returns the document and
 * the locked targets. The links are read again once the lock is held (a writer
 * of this document's links holds its lock, so they cannot change after that).
 */
export async function lockWithLinks(
  db: Db,
  orgId: string,
  documentId: string,
  more: string[] = [],
): Promise<{ doc: Document; targets: Document[] }> {
  const known = await linkTargets(db, orgId, documentId);
  const wanted = [...new Set([...more, ...known])].filter(
    (id) => id !== documentId,
  );
  const rows = await lockDocuments(db, orgId, [documentId, ...wanted]);
  // A link added between the read and the lock (its writer held the lock first): locking it now would take a second lock out of order.
  const held = new Set(rows.map((r) => r.id));
  const late = (await linkTargets(db, orgId, documentId)).filter(
    (id) => !held.has(id),
  );
  if (late.length) {
    throw new InvalidContentError(
      "changed_elsewhere",
      "The links of the document changed since they were read",
    );
  }
  return { doc: rows[0], targets: rows.slice(1) };
}

/** The action map's view of a row, with what credits took off the balance. */
async function stateOf(db: Db, row: Document): Promise<DocState> {
  const creditedSum = await creditedAmount(db, row.orgId, row.id);
  const [{ hasCredit }] = await db
    .select({ hasCredit: hasCreditSql("document") })
    .from(documents)
    .where(and(eq(documents.orgId, row.orgId), eq(documents.id, row.id)));
  return {
    kind: row.kind as Kind,
    status: row.status,
    issuer: row.issuer as DocState["issuer"],
    origin: row.origin,
    paidTotal: row.paidTotal,
    credited: hasCredit,
    openBalance: openBalance({
      payableTotal: row.payableTotal,
      paidTotal: row.paidTotal,
      credits: [creditedSum],
    }),
    deletedAt: row.deletedAt,
  };
}

/** The actions a stored row allows now: the action map with its open balance from the credits. */
export async function allowedActionsFor(
  db: Db,
  row: Document,
): Promise<string[]> {
  return allowedActions(await stateOf(db, row));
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
