import { and, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { contacts, documents, inboxItems } from "@opentab/db/schema";
import { documentConditions } from "./list-filters";
import type { Db } from "@opentab/db";
import {
  documentContact,
  documentsForKeys,
  listDay,
  listZone,
  pageKeys,
  type BranchFilters,
  type DocumentKey,
} from "./list";
import { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
import { decodeCursor, encodeCursor } from "./search-cursor";
import type { DocumentRow } from "./types";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 20;
const MAX_QUERY_LENGTH = 64;

export type SearchOptions = {
  query?: string;
  types?: DocumentKey["type"][];
  /** Inclusive ISO dates, against the day the list orders by (`listDay`). */
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
};

export type SearchResult =
  | {
      ok: true;
      documents: DocumentRow[];
      hasMore: boolean;
      nextCursor: string | null;
      /** The text that was matched, after cleaning and folding. */
      applied: string | null;
    }
  | { ok: false; reason: "invalid_cursor" };

/**
 * Text a person or a model typed, made safe to match: control characters
 * and lone surrogates go, white space collapses, length is capped.
 */
export function cleanSearchQuery(raw: string): string {
  const text = raw
    .replace(/\p{Cc}/gu, " ")
    .replace(/\p{Cs}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(text).slice(0, MAX_QUERY_LENGTH).join("");
}

/**
 * The searched columns per branch. A purchase's notes are matched but never
 * returned.
 */
function textMatch(pattern: string) {
  const like = (column: AnyPgColumn) =>
    sql`${foldSql(column)} LIKE ${pattern} ESCAPE '!'`;
  // A document without a name of its own is found by its contact's name.
  const inDocument = or(
    like(documents.counterpartyName),
    like(documents.number),
    like(documents.counterpartyTaxId),
    and(
      isNull(documents.counterpartyName),
      sql`exists (select 1 from ${contacts} where ${documentContact} and ${like(contacts.displayName)})`,
    ),
  );
  return {
    expense: or(
      inDocument,
      like(documents.notes),
      like(documents.internalNotes),
    ),
    invoice: inDocument,
    source: or(
      like(inboxItems.counterpartyName),
      like(inboxItems.documentNumber),
      like(inboxItems.counterpartyTaxId),
    ),
  };
}

/** Rows strictly after the cursor in the list's order. */
function afterCursor(
  cursor: NonNullable<ReturnType<typeof decodeCursor>>,
  branchType: DocumentKey["type"],
  day: AnyPgColumn | SQL,
  idColumn: AnyPgColumn,
): SQL {
  // Type names sort the same way in every collation (expense < invoice < source).
  const tail =
    branchType > cursor.t
      ? sql`true`
      : branchType === cursor.t
        ? sql`${idColumn} > ${cursor.i}::uuid`
        : sql`false`;
  if (cursor.d === null) return sql`(${day} IS NULL AND ${tail})`;
  return sql`(${day} < ${cursor.d}::date OR ${day} IS NULL OR (${day} = ${cursor.d}::date AND ${tail}))`;
}

/**
 * Searches org documents by keyset cursor, matching a substring of folded
 * columns; case, Greek accents and final sigma ignored. Query is one escaped
 * LIKE bound parameter, never SQL text. Every branch scoped by orgId.
 */
export async function searchDocuments(
  orgId: string,
  options: SearchOptions = {},
  db?: Db,
): Promise<SearchResult> {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1),
    MAX_LIMIT,
  );
  const cursor =
    options.cursor === undefined ? null : decodeCursor(options.cursor);
  if (options.cursor !== undefined && !cursor) {
    return { ok: false, reason: "invalid_cursor" };
  }

  const folded =
    options.query === undefined
      ? null
      : foldSearchText(cleanSearchQuery(options.query));
  // A query that cleaning emptied must not turn into "match everything".
  if (folded !== null && folded.length === 0) {
    return {
      ok: true,
      documents: [],
      hasMore: false,
      nextCursor: null,
      applied: "",
    };
  }
  const text = folded === null ? null : textMatch(`%${escapeLike(folded)}%`);
  const wanted = options.types ? new Set(options.types) : null;

  const zone = await listZone(orgId, db);
  const branch = (
    type: DocumentKey["type"],
    idColumn: AnyPgColumn,
  ): SQL | undefined => {
    const day = listDay(zone)[type];
    return and(
      type === "source" ? undefined : documentConditions(orgId, type),
      wanted && !wanted.has(type) ? sql`false` : undefined,
      options.from ? sql`${day} >= ${options.from}` : undefined,
      options.to ? sql`${day} <= ${options.to}` : undefined,
      text?.[type],
      cursor ? afterCursor(cursor, type, day, idColumn) : undefined,
    );
  };
  const filters: BranchFilters = {
    source: branch("source", inboxItems.id),
    expense: branch("expense", documents.id),
    invoice: branch("invoice", documents.id),
  };

  const keys = await pageKeys(orgId, limit + 1, filters, zone, db);
  const pageOfKeys = keys.slice(0, limit);
  const found = await documentsForKeys(orgId, pageOfKeys, db);
  // The cursor takes the last key's day, not the row's: a row may show none.
  const last = pageOfKeys[pageOfKeys.length - 1];
  const hasMore = keys.length > limit && last !== undefined;
  return {
    ok: true,
    documents: found,
    hasMore,
    nextCursor: hasMore
      ? encodeCursor({ d: last.day, t: last.type, i: last.id })
      : null,
    applied: folded,
  };
}
