import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { MOST_AMOUNT } from "@/lib/entities";
import { committedAmount, creditedAmount, isFromSource, room } from "./credits";
import {
  InvalidContentError,
  InvalidLinkError,
  translateDbError,
} from "./errors";
import { CREDIT_KINDS, isRecordStatus, type Kind } from "./kinds";
import { Money, minorUnits } from "./money";
import { assertPeriodOpen } from "./period";
import { lockWithLinks, requireAction } from "./state";
import { nextUpdatedAt } from "./version";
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

export const MAX_LINES = 1000;

/** The number of the first line whose quantity is not above 0 (the table wants more), or null. The one rule, also asked before an approval card. */
export function firstNonPositiveQuantity(
  lines: { quantity: string }[],
): number | null {
  const i = lines.findIndex((l) => new Money(l.quantity).lte(0));
  return i < 0 ? null : i + 1;
}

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

/** Computed amounts stay within what forms and imports take, so none reaches the database too large. */
function assertFits(lines: ComputedLine[], totals: Totals): void {
  const tooLarge = (amount: string) => new Money(amount).abs().gt(MOST_AMOUNT);
  const at = lines.findIndex((l) => tooLarge(l.netAmount));
  if (at >= 0) {
    throw new InvalidContentError(
      "line_too_large",
      `Line ${at + 1} is too large`,
      undefined,
      at + 1,
    );
  }
  if ([totals.taxInclusiveTotal, totals.payableTotal].some(tooLarge)) {
    throw new InvalidContentError("total_too_large", "The total is too large");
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
  existing?: Document,
): Promise<Totals> {
  if (content.lines.length > MAX_LINES) {
    throw new InvalidContentError(
      "too_many_lines",
      `A document holds at most ${MAX_LINES} lines`,
    );
  }
  const bad = firstNonPositiveQuantity(content.lines);
  if (bad !== null) {
    throw new InvalidContentError(
      "quantity_not_positive",
      `Line ${bad} needs a quantity above 0`,
      undefined,
      bad,
    );
  }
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
  assertFits(lines, totals);
  // A document that exists keeps covering what is paid and credited, whoever calls.
  if (existing) await assertTotalCovers(db, existing, totals.payableTotal);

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
      updatedAt: existing ? nextUpdatedAt(existing.updatedAt) : new Date(),
    })
    .where(and(eq(documents.orgId, orgId), eq(documents.id, doc.id)));
  return totals;
}

/**
 * The new payable total must still cover what is paid and credited on the
 * document; a credit note's total must still cover its link amounts, and a
 * credit with one link keeps that link equal to its total.
 */
async function assertTotalCovers(
  db: Db,
  doc: Document,
  payable: string,
): Promise<void> {
  const { orgId } = doc;
  if (CREDIT_KINDS.includes(doc.kind as Kind)) {
    const links = await db
      .select()
      .from(documentLinks)
      .where(
        and(
          eq(documentLinks.orgId, orgId),
          eq(documentLinks.type, "credits"),
          eq(documentLinks.fromDocumentId, doc.id),
        ),
      );
    const [only] = links;
    // The link is the whole credit (not a part of it): it follows the total.
    if (
      links.length === 1 &&
      only.amount !== null &&
      new Money(only.amount).eq(doc.payableTotal)
    ) {
      if (new Money(payable).lte(0)) {
        throw new InvalidContentError(
          "total_below_committed",
          "A credit note linked to a document needs a total above zero",
          "0.01",
        );
      }
      // The caller holds this lock already (lockWithLinks on the credit).
      const [target] = await db
        .select()
        .from(documents)
        .where(
          and(eq(documents.orgId, orgId), eq(documents.id, only.toDocumentId)),
        );
      const external = doc.issuer === "external";
      if (target.status === "void") {
        // A credit issued elsewhere keeps its link as it is.
        if (external) return;
        throw new InvalidLinkError(
          "void_document",
          "A void document takes no credit",
        );
      }
      const taken = await creditedAmount(db, orgId, target.id, doc.id);
      const left = room(target.payableTotal, taken, isFromSource(doc));
      if (new Money(payable).gt(left)) {
        throw new InvalidLinkError(
          "over_credit",
          "The credits exceed the document's total",
          left.toFixed(2),
        );
      }
      await db
        .update(documentLinks)
        .set({ amount: payable })
        .where(
          and(eq(documentLinks.orgId, orgId), eq(documentLinks.id, only.id)),
        );
      return;
    }
    // Otherwise the amounts stay as they are, and the total must still cover them.
    const committed = await committedAmount(db, orgId, doc.id);
    // A total already inside the 0.05 tolerance may be saved as it is; only a lower one is refused.
    if (
      new Money(payable).lt(committed) &&
      new Money(payable).lt(doc.payableTotal)
    ) {
      throw new InvalidContentError(
        "total_below_committed",
        "The total is below the amounts linked to other documents",
        committed,
      );
    }
    return;
  }
  const credited = await creditedAmount(db, orgId, doc.id);
  const minimum = new Money(doc.paidTotal).plus(credited).toFixed(2);
  if (
    new Money(payable).lt(minimum) &&
    new Money(payable).lt(doc.payableTotal)
  ) {
    throw new InvalidContentError(
      "total_below_committed",
      "The total is below what is paid or credited",
      minimum,
    );
  }
}
