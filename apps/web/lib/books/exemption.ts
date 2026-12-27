import { and, asc, eq } from "drizzle-orm";
import { documentLines, documentLineTaxes } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { ContentInput } from "./content";
import { InvalidContentError } from "./errors";

const refuse = (line: number) =>
  new InvalidContentError(
    "exemption_reason_required",
    `Line ${line} needs a VAT exemption reason before the sale is issued`,
    undefined,
    line,
  );

type Reason = {
  taxType: string;
  categoryCode?: string | null;
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
};

/** The VAT categories that carry a reason (EN 16931: E, O, AE, K, G). */
const NEEDS_REASON = ["E", "O", "AE", "K", "G"];

/** The one rule: a VAT line of one of them with neither a code nor a text has no reason. */
function assertReasons(lines: { line: number; taxes: Reason[] }[]): void {
  const missing = lines.find((l) =>
    l.taxes.some(
      (t) =>
        t.taxType === "vat" &&
        NEEDS_REASON.includes(t.categoryCode ?? "") &&
        !t.exemptionReasonCode?.trim() &&
        !t.exemptionReasonText?.trim(),
    ),
  );
  if (missing) throw refuse(missing.line);
}

/** A line may wait for its reason in a draft; a sale that OpenTab issues names it (BR-E-10, BR-O-10, BR-AE-10, BR-IC-10, BR-G-10). */
export function assertExemptionReasons(content: ContentInput): void {
  assertReasons(content.lines.map((l, i) => ({ line: i + 1, taxes: l.taxes })));
}

/** The same rule on the lines a draft holds, in the transaction that issues it. */
export async function assertStoredExemptionReasons(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  const rows = await db
    .select({
      line: documentLines.position,
      taxType: documentLineTaxes.taxType,
      categoryCode: documentLineTaxes.categoryCode,
      exemptionReasonCode: documentLineTaxes.exemptionReasonCode,
      exemptionReasonText: documentLineTaxes.exemptionReasonText,
    })
    .from(documentLineTaxes)
    .innerJoin(documentLines, eq(documentLines.id, documentLineTaxes.lineId))
    .where(
      and(
        eq(documentLineTaxes.orgId, orgId),
        eq(documentLineTaxes.documentId, documentId),
      ),
    )
    .orderBy(asc(documentLines.position));
  assertReasons(rows.map((r) => ({ line: r.line, taxes: [r] })));
}
