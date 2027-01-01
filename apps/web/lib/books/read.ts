import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { ContentInput } from "./content";
import { counterpartyPreview } from "./counterparty";
import { contentOf } from "./echo";
import type { Kind } from "./kinds";
import type { TaxType } from "./totals";

/** A document's lines in order, each with its tax rows. */
export async function storedLines(db: Db, orgId: string, id: string) {
  const of = (t: typeof documentLines | typeof documentLineTaxes) =>
    and(eq(t.orgId, orgId), eq(t.documentId, id));
  const lines = await db
    .select()
    .from(documentLines)
    .where(of(documentLines))
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(of(documentLineTaxes));
  return lines.map((l) => ({
    ...l,
    taxes: taxes
      .filter((t) => t.lineId === l.id)
      .map((t) => ({ ...t, taxType: t.taxType as TaxType })),
  }));
}

/** The stored lines as a write takes them: `recorded` keeps the stored amounts. */
export async function storedContent(
  db: Db,
  orgId: string,
  id: string,
  mode: ContentInput["mode"],
): Promise<ContentInput> {
  return contentOf(mode, await storedLines(db, orgId, id));
}

/** A document as stored: header, contact, and lines with their taxes. Null where it is not the organisation's. */
export async function storedDocument(
  db: Db,
  orgId: string,
  id: string,
  kind: Kind,
) {
  const [found] = await db
    .select({
      doc: documents,
      name: contacts.displayName,
      email: contacts.email,
    })
    .from(documents)
    .leftJoin(
      contacts,
      and(
        eq(contacts.orgId, documents.orgId),
        eq(contacts.id, documents.contactId),
      ),
    )
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!found) return null;
  const { doc } = found;
  const preview =
    (doc.status === "draft" || doc.status === "booked") && doc.contactId
      ? await counterpartyPreview(db, orgId, doc)
      : null;
  return {
    doc,
    contactName: found.name,
    contactEmail: found.email,
    preview,
    lines: await storedLines(db, orgId, id),
  };
}

export async function taxBreakdownOf(db: Db, orgId: string, id: string) {
  const t = documentLineTaxes;
  return await db
    .select({
      taxType: t.taxType,
      categoryCode: t.categoryCode,
      rate: t.rate,
      baseAmount: sql<string>`sum(${t.baseAmount})`,
      amount: sql<string>`sum(${t.amount})`,
    })
    .from(t)
    .where(and(eq(t.orgId, orgId), eq(t.documentId, id)))
    .groupBy(t.taxType, t.categoryCode, t.rate)
    .orderBy(asc(t.taxType), asc(t.categoryCode), asc(t.rate));
}

export async function linksOf(db: Db, orgId: string, id: string) {
  const sides = [
    ["from", documentLinks.fromDocumentId, documentLinks.toDocumentId],
    ["to", documentLinks.toDocumentId, documentLinks.fromDocumentId],
  ] as const;
  const links = [];
  for (const [direction, mine, other] of sides) {
    const rows = await db
      .select({
        type: documentLinks.type,
        documentId: documents.id,
        kind: documents.kind,
        number: documents.number,
        amount: documentLinks.amount,
        status: documents.status,
        issueDate: documents.issueDate,
        taxInclusiveTotal: documents.taxInclusiveTotal,
        payableTotal: documents.payableTotal,
        currencyCode: documents.currencyCode,
        deletedAt: documents.deletedAt,
      })
      .from(documentLinks)
      .innerJoin(
        documents,
        and(eq(documents.orgId, documentLinks.orgId), eq(documents.id, other)),
      )
      .where(and(eq(documentLinks.orgId, orgId), eq(mine, id)))
      .orderBy(asc(documents.id));
    links.push(
      ...rows.map((r) => ({
        ...r,
        deletedAt: r.deletedAt?.toISOString() ?? null,
        direction,
      })),
    );
  }
  return links;
}

const DATE_CHUNK = 1000;

/**
 * Issue dates of the organisation's live documents of the given kinds, by id.
 * An id of another organisation, of another kind or of a deleted document is
 * left out. Nothing is read for no kinds or no ids.
 */
export async function issueDatesOf(
  db: Db,
  orgId: string,
  ids: string[],
  kinds: readonly Kind[],
): Promise<Map<string, string>> {
  const dates = new Map<string, string>();
  if (kinds.length === 0) return dates;
  for (let i = 0; i < ids.length; i += DATE_CHUNK) {
    const rows = await db
      .select({ id: documents.id, date: documents.issueDate })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          inArray(documents.id, ids.slice(i, i + DATE_CHUNK)),
          inArray(documents.kind, [...kinds]),
          isNull(documents.deletedAt),
        ),
      );
    for (const r of rows) dates.set(r.id, r.date);
  }
  return dates;
}
