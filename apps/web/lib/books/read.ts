import { and, asc, eq, sql } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { counterpartyPreview } from "./counterparty";
import type { Kind } from "./kinds";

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
  return {
    doc,
    contactName: found.name,
    contactEmail: found.email,
    preview,
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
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
      })
      .from(documentLinks)
      .innerJoin(
        documents,
        and(eq(documents.orgId, documentLinks.orgId), eq(documents.id, other)),
      )
      .where(and(eq(documentLinks.orgId, orgId), eq(mine, id)));
    links.push(...rows.map((r) => ({ ...r, direction })));
  }
  return links;
}
