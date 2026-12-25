import { and, asc, eq, sql } from "drizzle-orm";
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

/** An exempt line may wait for its reason in a draft; a sale that is issued names it (BR-E-10). */
export function assertExemptionReasons(content: ContentInput): void {
  const index = content.lines.findIndex((l) =>
    l.taxes.some(
      (t) =>
        t.taxType === "vat" &&
        t.categoryCode === "E" &&
        !t.exemptionReasonCode?.trim() &&
        !t.exemptionReasonText?.trim(),
    ),
  );
  if (index >= 0) throw refuse(index + 1);
}

/** The same check on the lines a draft holds, in the transaction that issues it. */
export async function assertStoredExemptionReasons(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<void> {
  const [first] = await db
    .select({ position: documentLines.position })
    .from(documentLineTaxes)
    .innerJoin(documentLines, eq(documentLines.id, documentLineTaxes.lineId))
    .where(
      and(
        eq(documentLineTaxes.orgId, orgId),
        eq(documentLineTaxes.documentId, documentId),
        eq(documentLineTaxes.taxType, "vat"),
        eq(documentLineTaxes.categoryCode, "E"),
        sql`nullif(btrim(${documentLineTaxes.exemptionReasonCode}), '') is null`,
        sql`nullif(btrim(${documentLineTaxes.exemptionReasonText}), '') is null`,
      ),
    )
    .orderBy(asc(documentLines.position))
    .limit(1);
  if (first) throw refuse(first.position);
}
