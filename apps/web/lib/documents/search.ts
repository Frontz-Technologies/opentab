import { and, gte, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  contacts,
  documents,
  expenses,
  inboundDocuments,
  invoices,
} from "@opentab/db/schema";
import type { Kind } from "@/lib/books";
import { documentConditions } from "./list-filters";
import type { Db } from "@opentab/db";
import {
  documentContact,
  documentsForKeys,
  pageKeys,
  type BranchFilters,
  type DocumentKey,
} from "./list";
import { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
import { decodeCursor, encodeCursor } from "./search-cursor";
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
  /** Kinds read from `document`; default `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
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
    documentExpense: inDocument,
    documentInvoice: inDocument,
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

  const branch = (
    type: DocumentKey["type"],
    dateColumn: AnyPgColumn,
    idColumn: AnyPgColumn,
    side?: "documentExpense" | "documentInvoice",
  ): SQL | undefined => {
    // A document side is searched only when an enabled kind belongs to it.
    const base = side
      ? documentConditions(orgId, type as "expense" | "invoice", {
          documentKinds: options.documentKinds,
        })
      : undefined;
    if (side && !base) return undefined;
    return and(
      base,
      wanted && !wanted.has(type) ? sql`false` : undefined,
      options.from ? gte(dateColumn, options.from) : undefined,
      options.to ? lte(dateColumn, options.to) : undefined,
      text?.[side ?? type],
      cursor ? afterCursor(cursor, type, dateColumn, idColumn) : undefined,
    );
  };
  const filters: BranchFilters = {
    expense: branch("expense", expenses.expenseDate, expenses.id),
    invoice: branch("invoice", invoices.issueDate, invoices.id),
    source: branch("source", inboundDocuments.issueDate, inboundDocuments.id),
    documentExpense: branch(
      "expense",
      documents.issueDate,
      documents.id,
      "documentExpense",
    ),
    documentInvoice: branch(
      "invoice",
      documents.issueDate,
      documents.id,
      "documentInvoice",
    ),
  };

  const keys = await pageKeys(orgId, limit + 1, 0, filters, db);
  const pageOfKeys = keys.slice(0, limit);
  const found = await documentsForKeys(
    orgId,
    pageOfKeys,
    db,
    options.documentKinds,
  );
  const last = found[found.length - 1];
  const hasMore = keys.length > limit && last !== undefined;
  return {
    ok: true,
    documents: found,
    hasMore,
    nextCursor: hasMore
      ? encodeCursor({ d: last.date || null, t: last.type, i: last.id })
      : null,
    applied: folded,
  };
}
