import { z } from "zod";
import { and, asc, count, eq, sql } from "drizzle-orm";
import {
  documentAttachments,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  expenseCategories,
  files,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { creditedAmount } from "@/lib/books";
import { sanitizeUntrusted } from "@/lib/security";
import { isoDate, nullableText } from "../output";

/** What `get` adds to the header: the tax base per rate, links, payments and files. */
export const extras = z.object({
  categoryName: nullableText,
  lineCount: z.number().int(),
  taxBreakdown: z.array(
    z.object({
      taxType: z.string(),
      categoryCode: nullableText,
      rate: nullableText,
      baseAmount: z.string(),
      amount: z.string(),
    }),
  ),
  links: z.array(
    z.object({
      type: z.string(),
      /** from: this document credits or converts the other; to: the other does it to this one. */
      direction: z.enum(["from", "to"]),
      documentId: z.uuid(),
      kind: z.string(),
      number: nullableText,
      amount: nullableText,
    }),
  ),
  payments: z.array(
    z.object({
      paymentId: z.uuid(),
      paidOn: z.string(),
      amount: z.string(),
      currencyCode: z.string(),
      meansCode: nullableText,
      reference: nullableText,
      voidedAt: isoDate.nullable(),
    }),
  ),
  files: z.array(
    z.object({
      fileId: z.uuid(),
      name: z.string(),
      mimeType: z.string(),
      size: z.number().int(),
      provenance: z.string(),
    }),
  ),
});

/** Tax base and amount per type, category and rate, summed over the lines. */
async function taxBreakdownOf(db: Db, orgId: string, id: string) {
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

/** The documents this one links to or is linked from, with the other side's kind and number. */
async function linksOf(db: Db, orgId: string, id: string) {
  const other = (side: "from" | "to") =>
    side === "from" ? documentLinks.toDocumentId : documentLinks.fromDocumentId;
  const links = [];
  for (const side of ["from", "to"] as const) {
    const rows = await db
      .select({
        type: documentLinks.type,
        documentId: documents.id,
        kind: documents.kind,
        number: documents.number,
        amount: documentLinks.amount,
      })
      .from(documentLinks)
      .innerJoin(
        documents,
        and(
          eq(documents.orgId, documentLinks.orgId),
          eq(documents.id, other(side)),
        ),
      )
      .where(
        and(
          eq(documentLinks.orgId, orgId),
          eq(
            side === "from"
              ? documentLinks.fromDocumentId
              : documentLinks.toDocumentId,
            id,
          ),
        ),
      );
    links.push(...rows.map((r) => ({ ...r, direction: side })));
  }
  return links;
}

/** The payments allocated to the document. */
async function paymentsOf(db: Db, orgId: string, id: string) {
  const rows = await db
    .select({
      paymentId: payments.id,
      paidOn: payments.paidOn,
      amount: paymentAllocations.amount,
      currencyCode: payments.currencyCode,
      meansCode: payments.meansCode,
      reference: payments.reference,
      voidedAt: payments.voidedAt,
    })
    .from(paymentAllocations)
    .innerJoin(
      payments,
      and(
        eq(payments.orgId, paymentAllocations.orgId),
        eq(payments.id, paymentAllocations.paymentId),
      ),
    )
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.documentId, id),
      ),
    )
    .orderBy(asc(payments.paidOn), asc(payments.id));
  return rows.map((p) => ({
    ...p,
    voidedAt: p.voidedAt?.toISOString() ?? null,
  }));
}

/** The files attached to the document; the name is untrusted text. */
async function filesOf(db: Db, orgId: string, id: string) {
  const rows = await db
    .select({
      fileId: files.id,
      name: files.originalName,
      mimeType: files.mimeType,
      size: files.size,
      provenance: documentAttachments.provenance,
    })
    .from(documentAttachments)
    .innerJoin(
      files,
      and(
        eq(files.orgId, documentAttachments.orgId),
        eq(files.id, documentAttachments.fileId),
      ),
    )
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        eq(documentAttachments.documentId, id),
      ),
    )
    .orderBy(asc(documentAttachments.createdAt), asc(files.id));
  return rows.map((f) => ({
    ...f,
    name: sanitizeUntrusted(f.name, 255),
  }));
}

/** Every lookup names the organisation, so each one is read by its (org, id) key. */
export async function extrasOf(
  db: Db,
  orgId: string,
  doc: { id: string; categoryId: string | null },
): Promise<z.input<typeof extras> & { credited: string }> {
  const id = doc.id;
  const [lineN] = await db
    .select({ n: count() })
    .from(documentLines)
    .where(
      and(eq(documentLines.orgId, orgId), eq(documentLines.documentId, id)),
    );
  const [category] = doc.categoryId
    ? await db
        .select({ name: expenseCategories.name })
        .from(expenseCategories)
        .where(
          and(
            eq(expenseCategories.orgId, orgId),
            eq(expenseCategories.id, doc.categoryId),
          ),
        )
    : [];
  return {
    categoryName: category
      ? sanitizeUntrusted(category.name, 255) || null
      : null,
    lineCount: lineN.n,
    taxBreakdown: await taxBreakdownOf(db, orgId, id),
    links: await linksOf(db, orgId, id),
    payments: await paymentsOf(db, orgId, id),
    files: await filesOf(db, orgId, id),
    credited: await creditedAmount(db, orgId, id),
  };
}
