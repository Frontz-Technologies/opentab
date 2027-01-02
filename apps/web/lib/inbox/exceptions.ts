import {
  and,
  asc,
  count,
  eq,
  gte,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { companyZone } from "./company-day";
import type { AnyColumn, SQL } from "drizzle-orm";
import type { Difference } from "./reconcile-types";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
  type DocumentFlagKind,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { bookedVatAgrees } from "./booked-vat";
import { flagDocumentSlots } from "./flag-documents";
import { groupRank } from "./group-exceptions";
import {
  clampPage,
  DEFAULT_PAGE_SIZE,
  paginationOffset,
} from "@/lib/pagination";
import { sourceDateSql, undatedSourceSql } from "./source-date";
import type { ExceptionKind, ExceptionRow, FlagDetail } from "./types";
import type { Kind } from "@/lib/books";
import {
  documentIssueRows,
  type DocumentIssues,
  type IssueRow,
} from "./document-issues";
import { doubtStillStands } from "./payment-doubt";

export type ExceptionPeriod = { from?: string; to?: string };

function row(
  kind: ExceptionKind,
  fields: Partial<Omit<ExceptionRow, "kind">>,
): ExceptionRow {
  return {
    kind,
    documentId: null,
    documentKind: null,
    relatedDocumentId: null,
    inboxItemId: null,
    flagId: null,
    flagKind: null,
    flagDetail: null,
    date: null,
    ...fields,
  };
}

const isCandidate = (
  c: unknown,
): c is NonNullable<FlagDetail["candidates"]>[number] => {
  const { type, id, differences } = (c ?? {}) as Record<string, unknown>;
  return (
    (type === "purchase" || type === "invoice" || type === "credit_note") &&
    typeof id === "string" &&
    Array.isArray(differences)
  );
};

function flagDetail(detail: unknown): FlagDetail | null {
  if (!detail || typeof detail !== "object") return null;
  const {
    documentAmount,
    canonicalAmount,
    documentVat,
    canonicalVat,
    reason,
    differences,
    candidates,
    candidateCount,
    quote,
    paymentId,
    waiting,
  } = detail as Record<string, unknown>;
  const amount = (v: unknown) => (typeof v === "string" ? v : null);
  const bookedVat = amount(documentVat);
  const taxAmount = amount(canonicalVat);
  return {
    documentAmount: amount(documentAmount),
    canonicalAmount: amount(canonicalAmount),
    documentVat: bookedVat,
    canonicalVat: taxAmount,
    vatDiffers:
      taxAmount !== null && !bookedVatAgrees({ bookedVat }, { taxAmount }),
    ...(reason === "cancelled" && { cancelled: true }),
    ...(typeof waiting === "string" && { waiting: true }),
    ...(typeof reason === "string" && { reason }),
    ...(typeof quote === "string" && { quote }),
    ...(typeof paymentId === "string" && { paymentId }),
    ...(Array.isArray(differences) && {
      differences: differences as Difference[],
    }),
    ...(typeof candidateCount === "number" && { candidateCount }),
    ...(Array.isArray(candidates) && {
      candidates: candidates.filter(isCandidate),
    }),
  };
}

/** A fixed order for a to-do group: newest first, then id for ties. */
const newestFirst = (date: AnyColumn | SQL, id: AnyColumn) => [
  sql`${date} desc nulls last`,
  asc(id),
];

/** Bills and supplier credits with no file or no category, newest first. */
function purchaseExceptions(fromDocument: DocumentIssues): ExceptionRow[] {
  const purchaseRow = (kind: ExceptionKind, i: IssueRow) =>
    row(kind, {
      documentId: i.id,
      documentKind: i.kind as Kind,
      date: i.date,
    });
  return [
    ...fromDocument.receipt.map((i) =>
      purchaseRow(
        i.received ? "received_missing_pdf" : "expense_missing_receipt",
        i,
      ),
    ),
    ...fromDocument.category.map((i) =>
      purchaseRow("expense_missing_category", i),
    ),
    ...fromDocument.vat.map((i) => purchaseRow("expense_missing_vat", i)),
  ];
}

/** External invoices with no file. */
function invoiceExceptions(missing: IssueRow[]): ExceptionRow[] {
  return missing.map((i) =>
    row("issued_missing_pdf", {
      documentId: i.id,
      documentKind: i.kind as Kind,
      date: i.date,
    }),
  );
}

/** The open cards: the period does not filter them. */
const openCards = (db: Db, orgId: string) =>
  and(
    eq(documentFlags.orgId, orgId),
    eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
    ne(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
    doubtStillStands(db, orgId),
  );

/** The unmatched source records with no open flag, and the day each counts in. */
async function openRecords(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
  keepUndated = false,
) {
  const openFlag = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItems.id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const date = sourceDateSql(await companyZone(db, orgId));
  const inPeriod = [];
  if (period?.from) inPeriod.push(gte(date, period.from));
  if (period?.to) inPeriod.push(lte(date, period.to));
  // A record with no real date is a to-do in any period (the Inbox keeps it).
  const dated =
    inPeriod.length === 0
      ? undefined
      : keepUndated
        ? or(undatedSourceSql, and(...inPeriod))
        : and(...inPeriod);
  return {
    date,
    where: and(
      eq(inboxItems.orgId, orgId),
      eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      dated,
      notExists(openFlag),
    ),
  };
}

const recordRow = (d: { id: string; date: string }) =>
  row("unprocessed_source_record", { inboxItemId: d.id, date: d.date });

type Card = {
  id: string;
  inboxItemId: string | null;
  kind: DocumentFlagKind;
  detail: unknown;
};

async function cardRows(
  db: Db,
  orgId: string,
  cards: Card[],
): Promise<ExceptionRow[]> {
  const onDocument = await flagDocumentSlots(
    db,
    orgId,
    cards.map((f) => f.id),
  );
  return cards.map((f) =>
    row("open_flag", {
      flagId: f.id,
      ...onDocument.get(f.id),
      inboxItemId: f.inboxItemId,
      flagKind: f.kind,
      flagDetail: flagDetail(f.detail),
    }),
  );
}

const cardColumns = {
  id: documentFlags.id,
  inboxItemId: documentFlags.inboxItemId,
  kind: documentFlags.kind,
  detail: documentFlags.detailJson,
};

async function sourceExceptions(
  db: Db,
  orgId: string,
  period?: ExceptionPeriod,
): Promise<ExceptionRow[]> {
  const records = await openRecords(db, orgId, period);
  const unprocessed = await db
    .select({ id: inboxItems.id, date: records.date })
    .from(inboxItems)
    .where(records.where)
    .orderBy(...newestFirst(records.date, inboxItems.id));

  const cards = await db
    .select(cardColumns)
    .from(documentFlags)
    .where(openCards(db, orgId))
    .orderBy(...newestFirst(documentFlags.createdAt, documentFlags.id));

  return [...unprocessed.map(recordRow), ...(await cardRows(db, orgId, cards))];
}

/**
 * Lists org items needing attention. `period` filters expense or issue date
 * only; open flags are not. Foreign suppliers with zero VAT are never listed as
 * `expense_missing_vat`.
 */
export async function listExceptions(
  orgId: string,
  options: { period?: ExceptionPeriod } = {},
  db: Db,
): Promise<ExceptionRow[]> {
  const { period } = options;
  const fromDocument = await documentIssueRows(db, orgId, period);
  return [
    ...purchaseExceptions(fromDocument),
    ...invoiceExceptions(fromDocument.externalPdf),
    ...(await sourceExceptions(db, orgId, period)),
  ];
}

/** `groupRank` of a card, in SQL. */
const cardRank = sql.join(
  [
    sql`case ${documentFlags.kind}`,
    ...Object.values(DOCUMENT_FLAG_KIND).map(
      (kind) =>
        sql`when ${kind} then ${sql.raw(String(groupRank({ kind: "open_flag", flagKind: kind })))}`,
    ),
    sql`end`,
  ],
  sql` `,
);

const recordRank = sql.raw(
  String(groupRank({ kind: "unprocessed_source_record", flagKind: null })),
);

/**
 * One page of the Inbox: open flags by group, then unmatched source records,
 * newest first in each. `total` counts the whole list; a page past the end
 * shows the last one. Checks on booked expenses and invoices are not here.
 */
export async function listInbox(
  orgId: string,
  options: { period?: ExceptionPeriod; page: number },
  db: Db,
): Promise<{ rows: ExceptionRow[]; total: number; page: number }> {
  const records = await openRecords(db, orgId, options.period, true);
  const cards = openCards(db, orgId);
  const [counted] = await db
    .select({
      total:
        sql<number>`${db.select({ n: count() }).from(documentFlags).where(cards)} + ${db.select({ n: count() }).from(inboxItems).where(records.where)}`.mapWith(
          Number,
        ),
    })
    .from(sql`(select 1) as one`);
  const page = clampPage(options.page, counted.total);

  const list = unionAll(
    db
      .select({
        rank: sql<number>`${cardRank}`.as("rank"),
        made: sql<Date | null>`${documentFlags.createdAt}`.as("made"),
        date: sql<string | null>`null::date`.as("day"),
        id: sql<string>`${documentFlags.id}`.as("row_id"),
        inboxItemId: sql<string | null>`${documentFlags.inboxItemId}`.as(
          "item_id",
        ),
        kind: sql<DocumentFlagKind | null>`${documentFlags.kind}`.as("flag"),
        detail: sql<unknown>`${documentFlags.detailJson}`.as("detail"),
      })
      .from(documentFlags)
      .where(cards),
    db
      .select({
        rank: sql<number>`${recordRank}`.as("rank"),
        made: sql<Date | null>`null::timestamptz`.as("made"),
        date: sql<string | null>`${records.date}`.as("day"),
        id: sql<string>`${inboxItems.id}`.as("row_id"),
        inboxItemId: sql<string | null>`${inboxItems.id}`.as("item_id"),
        kind: sql<DocumentFlagKind | null>`null`.as("flag"),
        detail: sql<unknown>`null::jsonb`.as("detail"),
      })
      .from(inboxItems)
      .where(records.where),
  ).as("list");
  const found = await db
    .select()
    .from(list)
    .orderBy(
      asc(list.rank),
      sql`${list.made} desc`,
      sql`${list.date} desc nulls last`,
      asc(list.id),
    )
    .limit(DEFAULT_PAGE_SIZE)
    .offset(paginationOffset(page));

  // A card has a flag kind, a record none; the ranks keep the cards first.
  const shown = await cardRows(
    db,
    orgId,
    found.flatMap((f) => (f.kind ? [{ ...f, kind: f.kind }] : [])),
  );
  const rows = [
    ...shown,
    ...found.flatMap((f) =>
      f.kind ? [] : [recordRow({ id: f.id, date: f.date! })],
    ),
  ];
  return { rows, total: counted.total, page };
}
