import { and, asc, eq } from "drizzle-orm";
import { documentLines, documentLineTaxes } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { lacksExemptionReason } from "@/lib/entities";
import type { ContentInput } from "./content";
import { InvalidContentError } from "./errors";

const refuse = (line: number) =>
  new InvalidContentError(
    "exemption_reason_required",
    `Line ${line} needs a VAT exemption reason before the sale is issued`,
    undefined,
    line,
  );

type Reason = Parameters<typeof lacksExemptionReason>[0];

function assertReasons(lines: { line: number; taxes: Reason[] }[]): void {
  const missing = lines.find((l) => l.taxes.some(lacksExemptionReason));
  if (missing) throw refuse(missing.line);
}

/** A line may wait for its reason in a draft; a sale that OpenTab issues, or a quote it sends, names it (BR-E-10, BR-O-10, BR-AE-10, BR-IC-10, BR-G-10). */
export function assertExemptionReasons(content: ContentInput): void {
  assertReasons(content.lines.map((l, i) => ({ line: i + 1, taxes: l.taxes })));
}

/** The same rule on the lines a draft holds, in the transaction that issues or sends it. */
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
