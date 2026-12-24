import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { InvalidContentError, translateDbError } from "./errors";
import { Money, minorUnits } from "./money";
import { isRecordStatus } from "./kinds";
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

const tooMany = (value: string, decimals: number): boolean =>
  new Money(value).decimalPlaces() > decimals;

/** Quantity has at most 4 decimals, unit price 6, and stated amounts the currency's own. */
function assertDecimals(content: ContentInput, currency: string): void {
  const max = minorUnits(currency);
  const stated =
    content.mode === "recorded"
      ? content.lines.flatMap((l) => [
          l.netAmount,
          ...l.taxes.flatMap((t) => [t.baseAmount, t.amount]),
        ])
      : (content.documentTaxes ?? []).map((t) => t.amount);
  if (
    content.lines.some(
      (l) => tooMany(l.quantity, 4) || tooMany(l.unitPrice, 6),
    ) ||
    stated.some((a) => tooMany(a, max))
  ) {
    throw new InvalidContentError(
      "too_many_decimals",
      `Quantity allows 4 decimals, unit price 6, amounts as many as ${currency}`,
    );
  }
}

/**
 * Replaces all lines and line taxes of a document and sets its total columns:
 * the one place these are written (the header, status and rights are checked by
 * the callers). Returns the totals.
 */
export async function writeContent(
  db: Db,
  orgId: string,
  doc: { id: string; currencyCode: string; pricesIncludeTax: boolean },
  content: ContentInput,
  extra: Partial<typeof documents.$inferInsert> = {},
  before?: (totals: Totals) => Promise<void>,
): Promise<Totals> {
  assertDecimals(content, doc.currencyCode);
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
  await before?.(totals);

  await db
    .delete(documentLines)
    .where(
      and(eq(documentLines.orgId, orgId), eq(documentLines.documentId, doc.id)),
    );
  const lineRows = content.lines.map((l, i) => ({
    id: randomUUID(),
    orgId,
    documentId: doc.id,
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
      const extras: TaxContent | undefined = content.lines[i].taxes[j];
      return {
        orgId,
        documentId: doc.id,
        lineId: lineRows[i].id,
        taxType: t.taxType,
        categoryCode: t.categoryCode,
        rate: t.rate,
        baseAmount: t.baseAmount,
        amount: t.amount,
        exemptionReasonCode: extras?.exemptionReasonCode ?? null,
        exemptionReasonText: extras?.exemptionReasonText ?? null,
        taxRateId: extras?.taxRateId ?? null,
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
      ...extra,
      amountsMode: content.mode,
      updatedAt: new Date(),
    })
    .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  return totals;
}

/**
 * Replaces the lines of an existing document, under its row lock, and
 * optionally moves the issue date. Both the old and the new date must be in an
 * open period.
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
  if (isRecordStatus(doc.status)) {
    await assertPeriodOpen(db, orgId, [doc.issueDate, input.issueDate]);
  }
  return translateDbError(async () => {
    return writeContent(
      db,
      orgId,
      doc,
      content,
      input.issueDate ? { issueDate: input.issueDate } : {},
    );
  });
}
