import { and, gte, lte, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { expenses, inboundDocuments, invoices } from "@opentab/db/schema";
import {
  documentsForKeys,
  pageKeys,
  type BranchFilters,
  type DocumentKey,
} from "./list";
import { decodeCursor, encodeCursor, escapeLike } from "./search-cursor";
import { foldSearchText, foldSql } from "./search-fold";
import type { DocumentRow } from "./types";

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 20;
export const MAX_QUERY_LENGTH = 64;

export type SearchOptions = {
  query?: string;
  types?: DocumentKey["type"][];
  /** Inclusive ISO dates. */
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
 * The searched columns per branch. `description` is matched but never
 * returned.
 */
function textMatch(pattern: string) {
  const like = (column: AnyPgColumn) =>
    sql`${foldSql(column)} LIKE ${pattern} ESCAPE '!'`;
  return {
    expense: or(
      like(expenses.contactName),
      like(expenses.supplierInvoiceNumber),
      like(expenses.expenseNumber),
      like(expenses.contactVatNumber),
      like(expenses.description),
    ),
    invoice: or(
      like(invoices.contactName),
      like(invoices.invoiceNumber),
      like(invoices.contactVatNumber),
    ),
    source: or(
      like(inboundDocuments.counterpartyName),
      like(inboundDocuments.documentNumber),
      like(inboundDocuments.counterpartyTaxId),
    ),
  };
}

/** Rows strictly after the cursor in the list's order. */
function afterCursor(
  cursor: NonNullable<ReturnType<typeof decodeCursor>>,
  branchType: DocumentKey["type"],
  dateColumn: AnyPgColumn,
  idColumn: AnyPgColumn,
): SQL {
  // Type names sort the same way in every collation (expense < invoice < source).
  const tail =
    branchType > cursor.t
      ? sql`true`
      : branchType === cursor.t
        ? sql`${idColumn} > ${cursor.i}::uuid`
        : sql`false`;
  if (cursor.d === null) return sql`(${dateColumn} IS NULL AND ${tail})`;
  return sql`(${dateColumn} < ${cursor.d}::date OR ${dateColumn} IS NULL OR (${dateColumn} = ${cursor.d}::date AND ${tail}))`;
}

/**
 * Searches the org's documents in the same union and order as
 * `listDocuments`, by keyset cursor. The text is matched as a substring of
 * the folded columns (case, Greek accents and final sigma ignored). It
 * reaches the database as one escaped LIKE pattern passed as a bound
 * parameter, never as SQL text. Every branch is scoped by `orgId`.
 */
export async function searchDocuments(
  orgId: string,
  options: SearchOptions = {},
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

  const branch = (
    type: DocumentKey["type"],
    dateColumn: AnyPgColumn,
    idColumn: AnyPgColumn,
  ): SQL | undefined =>
    and(
      wanted && !wanted.has(type) ? sql`false` : undefined,
      options.from ? gte(dateColumn, options.from) : undefined,
      options.to ? lte(dateColumn, options.to) : undefined,
      text?.[type],
      cursor ? afterCursor(cursor, type, dateColumn, idColumn) : undefined,
    );
  const filters: BranchFilters = {
    expense: branch("expense", expenses.expenseDate, expenses.id),
    invoice: branch("invoice", invoices.issueDate, invoices.id),
    source: branch("source", inboundDocuments.issueDate, inboundDocuments.id),
  };

  const keys = await pageKeys(orgId, {}, limit + 1, 0, filters);
  const pageOfKeys = keys.slice(0, limit);
  const documents = await documentsForKeys(orgId, pageOfKeys);
  const last = documents[documents.length - 1];
  const hasMore = keys.length > limit && last !== undefined;
  return {
    ok: true,
    documents,
    hasMore,
    nextCursor: hasMore
      ? encodeCursor({ d: last.date || null, t: last.type, i: last.id })
      : null,
    applied: folded,
  };
}
