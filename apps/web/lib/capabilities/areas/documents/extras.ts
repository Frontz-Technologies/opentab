import { z } from "zod";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentAttachments,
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
import { currentCopies, sendOutcome } from "@/lib/country";
import { isoDate, nullableText } from "../output";

/** The status word of each stored submission status. */
export const STATUS_WORD = Object.fromEntries(
  Object.entries(STATUS).map(([word, n]) => [n, word.toLowerCase()]),
) as Record<number, string>;

/** What `get` adds to the header: the tax base per rate, links, payments, files and what is known about each send. */
export const extras = z.object({
  categoryName: nullableText,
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
      /** The other document, as the page that lists the link shows it. */
      status: z.string(),
      issueDate: z.string(),
      taxInclusiveTotal: z.string(),
      payableTotal: z.string(),
      currencyCode: z.string(),
    }),
  ),
  payments: z.array(
    z.object({
      paymentId: z.uuid(),
      paidOn: z.string(),
      /** The part that pays this document. */
      amount: z.string(),
      /** The whole payment, which may pay other documents too. */
      paymentAmount: z.string(),
      currencyCode: z.string(),
      meansCode: nullableText,
      reference: nullableText,
      voidedAt: isoDate.nullable(),
    }),
  ),
  /** One entry per attempt at an integration, newest first. Codes and ids only: no stored message or payload. */
  submissions: z.array(
    z.object({
      integration: z.string(),
      status: z.string(),
      externalId: nullableText,
      qrUrl: nullableText,
      errorCode: nullableText,
      /** Nobody knows whether this send arrived: a copy may exist there. */
      unclear: z.boolean(),
      /** The attempt that says what this integration holds; the others are history. */
      current: z.boolean(),
      submittedAt: isoDate.nullable(),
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

async function linksOf(db: Db, orgId: string, id: string) {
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

async function paymentsOf(db: Db, orgId: string, id: string) {
  const rows = await db
    .select({
      paymentId: payments.id,
      paidOn: payments.paidOn,
      amount: paymentAllocations.amount,
      paymentAmount: payments.amount,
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

async function submissionsOf(db: Db, orgId: string, id: string) {
  const rows = await db
    .select({
      kind: submissions.kind,
      status: submissions.status,
      externalId: submissions.externalId,
      qrUrl: submissions.qrUrl,
      errorCode: submissions.errorCode,
      submittedAt: submissions.submittedAt,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
    })
    .from(submissions)
    .where(and(eq(submissions.orgId, orgId), eq(submissions.documentId, id)))
    .orderBy(desc(submissions.createdAt), desc(submissions.id));
  const current = new Set(currentCopies(rows));
  return rows.map((r) => ({
    integration: r.kind,
    status: STATUS_WORD[r.status] ?? "unknown",
    externalId: r.externalId,
    qrUrl: r.qrUrl,
    errorCode: r.errorCode,
    unclear: sendOutcome(r) === "unclear",
    current: current.has(r),
    submittedAt: r.submittedAt?.toISOString() ?? null,
  }));
}

async function filesOf(db: Db, orgId: string, id: string) {
  return await db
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
}

export async function extrasOf(
  db: Db,
  orgId: string,
  doc: { id: string; categoryId: string | null },
): Promise<z.input<typeof extras> & { credited: string }> {
  const id = doc.id;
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
    categoryName: category?.name ?? null,
    taxBreakdown: await taxBreakdownOf(db, orgId, id),
    links: await linksOf(db, orgId, id),
    payments: await paymentsOf(db, orgId, id),
    submissions: await submissionsOf(db, orgId, id),
    files: await filesOf(db, orgId, id),
    credited: await creditedAmount(db, orgId, id),
  };
}
