import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { contacts, documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { balanceOf, creditedSql } from "./balance";
import { InvalidSearchError } from "./errors";
import { DIRECTION, type Kind } from "./kinds";
import { KIND_STATUSES, allowedActions } from "./transitions";

export type SearchInput = {
  orgId: string;
  kind: Kind;
  status?: string;
  contactId?: string;
  /** Part of the number, the counterparty's name or the contact's name. */
  query?: string;
  /** Issue date range, both ends included. */
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
};

const encode = (d: { issueDate: string; id: string }) =>
  Buffer.from(JSON.stringify([d.issueDate, d.id])).toString("base64url");

function decode(cursor: string): [string, string] {
  try {
    const [date, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^[0-9a-f-]{36}$/.test(id)) {
      return [date, id];
    }
  } catch {
    // falls through to the refusal
  }
  throw new InvalidSearchError("bad_cursor");
}

/**
 * One page of the documents of one kind, newest issue date first (id breaks a
 * tie), with the contact's name, each row's open balance and payment state, and
 * the total of the whole filter. One statement: the total is a subquery with
 * the same filter, and the credits of a row a correlated subquery. The
 * organisation is in every join, so each lookup uses an index.
 */
export function searchQuery(db: Db, input: SearchInput) {
  const { orgId, kind } = input;
  if (input.status && !KIND_STATUSES[kind].includes(input.status)) {
    throw new InvalidSearchError("unknown_status", KIND_STATUSES[kind]);
  }
  if (input.from && input.to && input.from > input.to) {
    throw new InvalidSearchError("date_range");
  }
  const q = input.query?.trim().replace(/[\\%_]/g, "\\$&");
  const like = q ? `%${q}%` : null;
  const filter = and(
    eq(documents.orgId, orgId),
    eq(documents.direction, DIRECTION[kind]),
    eq(documents.kind, kind),
    isNull(documents.deletedAt),
    input.status ? eq(documents.status, input.status) : undefined,
    input.contactId ? eq(documents.contactId, input.contactId) : undefined,
    input.from ? gte(documents.issueDate, input.from) : undefined,
    input.to ? lte(documents.issueDate, input.to) : undefined,
    like
      ? or(
          ilike(documents.number, like),
          ilike(documents.counterpartyName, like),
          ilike(contacts.displayName, like),
        )
      : undefined,
  );
  const join = and(
    eq(contacts.orgId, documents.orgId),
    eq(contacts.id, documents.contactId),
  );
  const total = db
    .select({ n: count() })
    .from(documents)
    .leftJoin(contacts, join)
    .where(filter);
  const at = input.cursor ? decode(input.cursor) : null;
  const after = at
    ? sql`(${documents.issueDate}, ${documents.id}) < (${at[0]}, ${at[1]})`
    : undefined;
  return db
    .select({
      doc: documents,
      name: contacts.displayName,
      credited: creditedSql("document"),
      total: sql<number>`(${total})`,
    })
    .from(documents)
    .leftJoin(contacts, join)
    .where(and(filter, after))
    .orderBy(desc(documents.issueDate), desc(documents.id))
    .limit(Math.min(Math.max(input.limit ?? 20, 1), 100) + 1);
}

export type SearchRow = {
  doc: Document;
  contactName: string | null;
  balance: ReturnType<typeof balanceOf>;
  allowedActions: string[];
};

export async function searchDocuments(
  db: Db,
  input: SearchInput,
): Promise<{ rows: SearchRow[]; total: number; nextCursor: string | null }> {
  const found = await searchQuery(db, input);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const page = found.slice(0, limit);
  return {
    rows: page.map((r) => {
      const balance = balanceOf(r.doc, String(r.credited));
      return {
        doc: r.doc,
        contactName: r.name,
        balance,
        // The row's credits are in hand: no query per row for the actions.
        allowedActions: allowedActions({
          kind: r.doc.kind as Kind,
          status: r.doc.status,
          issuer: r.doc.issuer as "opentab" | "external",
          paidTotal: r.doc.paidTotal,
          openBalance: balance?.openBalance ?? "0.00",
          deletedAt: r.doc.deletedAt,
        }),
      };
    }),
    total: Number(found[0]?.total ?? 0),
    nextCursor: found.length > limit ? encode(page[page.length - 1].doc) : null,
  };
}
