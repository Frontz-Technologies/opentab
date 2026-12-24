import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { assertPeriodOpen } from "./period";
import { lockDocument, requireAction } from "./state";
import {
  computeDocument,
  totalsFromRows,
  type ComputedLine,
  type DocumentTaxInput,
  type TaxInput,
  type Totals,
} from "./totals";

export type TaxContent = TaxInput & {
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
  taxRateId?: string | null;
};
export type LineContent = {
  name: string;
  description?: string | null;
  productId?: string | null;
  unitCode?: string | null;
  quantity: string;
  unitPrice: string;
};
export type ContentInput =
  | {
      /** OpenTab computes nets and tax amounts (documents it issues, drafts, manual bills). */
      mode: "computed";
      lines: (LineContent & { taxes: TaxContent[] })[];
      documentTaxes?: DocumentTaxInput[];
    }
  | {
      /** The source's amounts are stored as stated; only the totals are summed. */
      mode: "recorded";
      lines: (LineContent & {
        netAmount: string;
        taxes: (TaxContent & { baseAmount: string; amount: string })[];
      })[];
    };

// 11 columns a row keeps one statement far below the 65535 parameter limit.
const CHUNK = 500;

async function insertChunks<T>(
  rows: T[],
  insert: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    await insert(rows.slice(i, i + CHUNK));
  }
}

/**
 * The only writer of lines, line taxes and the total columns. Replaces all
 * rows of the document in one transaction (the caller's), under the row lock,
 * and optionally moves the issue date. Both the old and the new date must be in
 * an open period.
 */
export async function saveDocumentContent(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    issueDate?: string;
    content: ContentInput;
  },
): Promise<Totals> {
  const { orgId, documentId, content } = input;
  const doc = await lockDocument(db, orgId, documentId);
  requireAction(doc, "update");
  await assertPeriodOpen(db, orgId, [doc.issueDate, input.issueDate]);

  const lines: ComputedLine[] =
    content.mode === "computed"
      ? computeDocument({
          currency: doc.currencyCode,
          pricesIncludeTax: doc.pricesIncludeTax,
          lines: content.lines.map((l, i) => ({ ...l, position: i + 1 })),
          documentTaxes: content.documentTaxes,
        }).lines
      : content.lines.map((l, i) => ({
          position: i + 1,
          netAmount: l.netAmount,
          taxes: l.taxes,
        }));
  const totals = totalsFromRows(lines);

  await db
    .delete(documentLines)
    .where(
      and(
        eq(documentLines.orgId, orgId),
        eq(documentLines.documentId, documentId),
      ),
    );
  const lineRows = content.lines.map((l, i) => ({
    id: randomUUID(),
    orgId,
    documentId,
    position: i + 1,
    productId: l.productId ?? null,
    name: l.name,
    description: l.description ?? null,
    quantity: l.quantity,
    unitCode: l.unitCode ?? null,
    unitPrice: l.unitPrice,
    netAmount: lines[i].netAmount,
  }));
  await insertChunks(lineRows, (rows) => db.insert(documentLines).values(rows));
  const taxRows = lines.flatMap((line, i) =>
    line.taxes.map((t, j) => {
      // Computed rows keep the input order; document taxes come after and carry no extras.
      const extra: TaxContent | undefined = content.lines[i].taxes[j];
      return {
        orgId,
        documentId,
        lineId: lineRows[i].id,
        taxType: t.taxType,
        categoryCode: t.categoryCode,
        rate: t.rate,
        baseAmount: t.baseAmount,
        amount: t.amount,
        exemptionReasonCode: extra?.exemptionReasonCode ?? null,
        exemptionReasonText: extra?.exemptionReasonText ?? null,
        taxRateId: extra?.taxRateId ?? null,
      };
    }),
  );
  await insertChunks(taxRows, (rows) =>
    db.insert(documentLineTaxes).values(rows),
  );

  await db
    .update(documents)
    .set({
      ...totals,
      ...(input.issueDate ? { issueDate: input.issueDate } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
  return totals;
}
