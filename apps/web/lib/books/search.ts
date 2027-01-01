import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  contacts,
  documents,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";
import { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
import {
  balanceOf,
  creditedSql,
  hasCreditSql,
  isPayableKind,
  openBalanceSql,
} from "./balance";
import { InvalidSearchError } from "./errors";
import { DIRECTION, RECORD_STATUSES, type Kind } from "./kinds";
import { KIND_STATUSES, allowedActions } from "./transitions";

export type SearchInput = {
  orgId: string;
  kind: Kind;
  /** Kinds listed along with `kind`; a `view` keeps to `kind`. */
  alsoKinds?: readonly Kind[];
  /** A condition on `document` from a module above this one. */
  where?: SQL;
  status?: string;
  contactId?: string;
  /** Part of the number, a name or, on a purchase, the notes; case and accents do not matter. */
  query?: string;
  /** Issue date range, both ends included. */
  from?: string;
  to?: string;
  /**
   * `draft`; `unpaid` (issued or booked, something left to pay); `open` (unpaid, not overdue); `paid`
   * (a payment was made and nothing is left); `overdue` (something left, due before `today`).
   * Whole-list filters in SQL, with the same open balance as `get`.
   */
  view?: "draft" | "unpaid" | "open" | "paid" | "overdue";
  /** The organisation's day (YYYY-MM-DD); `open` and `overdue` need it. */
  today?: string;
  /** Rows to skip; not together with `cursor`. */
  offset?: number;
  cursor?: string;
  limit?: number;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const recordStatuses = sql.join(
  RECORD_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

/** SQL for `input.view`: nothing for a kind that takes no payments. */
function viewFilter({ view, today, kind }: SearchInput) {
  if (!view) return undefined;
  if (view === "draft") return eq(documents.status, "draft");
  if (!isPayableKind(kind)) return sql`false`;
  const open = openBalanceSql();
  const counted = sql`${documents.status} in (${recordStatuses})`;
  if (view === "paid") {
    return sql`${counted} and ${documents.payableTotal} > 0 and ${documents.paidTotal} > 0 and ${open} = 0`;
  }
  if (view === "unpaid") return sql`${counted} and ${open} > 0`;
  if (!today || !DAY.test(today))
    throw new InvalidSearchError("today_required");
  const late = sql`${documents.dueDate} < ${today}::date`;
  return sql`${counted} and ${open} > 0 and ${view === "overdue" ? late : sql`not coalesce(${late}, false)`}`;
}

/**
 * `currentCopies` and `sendOutcome` of lib/country in SQL: a confirmed attempt
 * first, else the newest real one (a refusal before sending is no attempt);
 * `unclear` for a failed send with no clear answer. A test holds it equal to
 * `copyWord`.
 */
const copySql = sql<{
  status: number;
  unclear: boolean;
} | null>`(select json_build_object(
    'status', s.status,
    'unclear', s.status in (${STATUS.FAILED}, ${STATUS.FAILED_PERMANENT})
      and s.attempt_count > 0
      and (s.error_code = ${SEND_UNCLEAR_CODE} or (s.error_code is null and s.response_json is null)))
  from country_integration_submission s
  where s.org_id = ${documents.orgId} and s.document_id = ${documents.id}
    and (s.status <> ${STATUS.FAILED} or s.attempt_count > 0)
  order by (s.status = ${STATUS.CONFIRMED}) desc, s.created_at desc, s.id desc limit 1)`;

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

function filterOf(input: SearchInput) {
  const { orgId, kind } = input;
  if (input.status && !KIND_STATUSES[kind].includes(input.status)) {
    throw new InvalidSearchError("unknown_status", KIND_STATUSES[kind]);
  }
  if (input.from && input.to && input.from > input.to) {
    throw new InvalidSearchError("date_range");
  }
  const folded = foldSearchText(input.query?.trim() ?? "");
  const like = folded ? `%${escapeLike(folded)}%` : null;
  const matches = (column: Parameters<typeof foldSql>[0]) =>
    sql`${foldSql(column)} LIKE ${like} ESCAPE '!'`;
  return and(
    eq(documents.orgId, orgId),
    eq(documents.direction, DIRECTION[kind]),
    inArray(documents.kind, [
      kind,
      ...((!input.view && input.alsoKinds) || []),
    ]),
    isNull(documents.deletedAt),
    input.status ? eq(documents.status, input.status) : undefined,
    viewFilter(input),
    input.contactId ? eq(documents.contactId, input.contactId) : undefined,
    input.from ? gte(documents.issueDate, input.from) : undefined,
    input.to ? lte(documents.issueDate, input.to) : undefined,
    like
      ? or(
          matches(documents.number),
          matches(documents.counterpartyName),
          matches(contacts.displayName),
          DIRECTION[kind] === "purchase" ? matches(documents.notes) : undefined,
        )
      : undefined,
    input.where,
  );
}

const join = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);

/** The number of documents the filter matches, whatever page was asked for. */
async function searchTotal(db: Db, input: SearchInput) {
  const [row] = await db
    .select({ n: count() })
    .from(documents)
    .leftJoin(contacts, join)
    .where(filterOf(input));
  return row.n;
}

/**
 * One page (and one more row, to know whether another follows) of the
 * documents, newest issue date first (a purchase entered later, then the id,
 * breaks a tie), with the contact's name and each row's credits as a correlated subquery. The
 * organisation is in every join, so each lookup uses an index.
 */
export function searchQuery(db: Db, input: SearchInput) {
  const filter = filterOf(input);
  if (input.offset && input.cursor) throw new InvalidSearchError("bad_cursor");
  const at = input.cursor ? decode(input.cursor) : null;
  const purchases = DIRECTION[input.kind] === "purchase";
  // The cursor names a row, so its creation time is read back at full precision.
  const after = !at
    ? undefined
    : purchases
      ? sql`(${documents.issueDate}, ${documents.createdAt}, ${documents.id}) < (${at[0]}, (select c.created_at from document c where c.org_id = ${input.orgId} and c.id = ${at[1]}), ${at[1]})`
      : sql`(${documents.issueDate}, ${documents.id}) < (${at[0]}, ${at[1]})`;
  return db
    .select({
      doc: documents,
      name: contacts.displayName,
      credited: creditedSql("document"),
      hasCredit: hasCreditSql("document"),
      copy: copySql,
    })
    .from(documents)
    .leftJoin(contacts, join)
    .where(and(filter, after))
    .orderBy(
      desc(documents.issueDate),
      ...(purchases ? [desc(documents.createdAt)] : []),
      desc(documents.id),
    )
    .limit(Math.min(Math.max(input.limit ?? 20, 1), 100) + 1)
    .offset(input.offset ?? 0);
}

export type SearchRow = {
  doc: Document;
  contactName: string | null;
  /** Status number of the copy at the tax authority (see `copySql`), null when none was sent. */
  copyStatus: number | null;
  /** The copy is a failed send with no clear answer (`copyWordOf` turns it into `unclear`). */
  copyUnclear: boolean;
  balance: ReturnType<typeof balanceOf>;
  allowedActions: string[];
};

export async function searchDocuments(
  db: Db,
  input: SearchInput,
): Promise<{ rows: SearchRow[]; total: number; nextCursor: string | null }> {
  const found = await searchQuery(db, input);
  // Counted on its own: an empty page (a cursor past the end) still has a real total.
  const total = await searchTotal(db, input);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const page = found.slice(0, limit);
  return {
    rows: page.map((r) => {
      const balance = balanceOf(r.doc, String(r.credited));
      return {
        doc: r.doc,
        contactName: r.name,
        copyStatus: r.copy?.status ?? null,
        copyUnclear: r.copy?.unclear ?? false,
        balance,
        allowedActions: allowedActions({
          kind: r.doc.kind as Kind,
          status: r.doc.status,
          issuer: r.doc.issuer as "opentab" | "external",
          origin: r.doc.origin,
          paidTotal: r.doc.paidTotal,
          credited: r.hasCredit,
          openBalance: balance?.openBalance ?? "0.00",
          deletedAt: r.doc.deletedAt,
        }),
      };
    }),
    total,
    nextCursor: found.length > limit ? encode(page[page.length - 1].doc) : null,
  };
}
