import type { InboundBuildFailure, InboundDocument } from "@opentab/db/schema";
import { SOURCE_RECORD_KIND } from "./types";
import type { NotDraftableReason } from "./draft-source-record";

/** The card text for the code a failed build left on the row. */
const BUILD_FAILURE_REASON: Record<InboundBuildFailure, NotDraftableReason> = {
  period_closed: "build_period_closed",
  exemption_reason_required: "build_exemption_reason",
  kept_back_exceeds_total: "build_kept_back",
  currency_not_eur: "build_currency",
  org_currency_not_eur: "build_org_currency",
  number_conflict: "build_number_conflict",
  totals_mismatch: "build_totals",
  vat_without_rate: "build_vat_without_rate",
  supplier_required: "supplier_required",
};

/** A credit note keeps its own texts for the two causes its row shows. */
export function failedBuildReason(
  doc: InboundDocument,
): NotDraftableReason | null {
  const code = doc.buildFailure;
  if (!code) return null;
  if (doc.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    if (code === "currency_not_eur") return "credit_currency";
    if (code === "totals_mismatch") return "credit_totals";
  }
  return BUILD_FAILURE_REASON[code] ?? null;
}
