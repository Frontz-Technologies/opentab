import { and, asc, eq } from "drizzle-orm";
import { documentLines, documentLineTaxes } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { ContentInput } from "./content";
import { InvalidContentError } from "./errors";

const refuse = (line: number) =>
  new InvalidContentError(
    "exemption_reason_required",
    `Line ${line} is exempt from VAT and needs a reason before the sale is issued`,
    undefined,
    line,
  );

type Reason = {
  taxType: string;
  categoryCode?: string | null;
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
};

/** The one rule: an exempt VAT line with neither a code nor a text has no reason. */
function assertReasons(lines: { line: number; taxes: Reason[] }[]): void {
  const missing = lines.find((l) =>
    l.taxes.some(
      (t) =>
        t.taxType === "vat" &&
        t.categoryCode === "E" &&
        !t.exemptionReasonCode?.trim() &&
        !t.exemptionReasonText?.trim(),
    ),
  );
  if (missing) throw refuse(missing.line);
}

/** An exempt line may wait for its reason in a draft; a sale that OpenTab issues names it (BR-E-10). */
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
