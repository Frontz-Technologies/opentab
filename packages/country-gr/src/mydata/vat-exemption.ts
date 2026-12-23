import {
  VAT_EXEMPTION_REQUIRED_MESSAGE,
  taxTableFor,
} from "@opentab/country-kit";
import { vatTable, type VatExemptionCategory } from "../tax-tables";
import { RULES_YEAR } from "../tax-calculator";

const exemptions = () => taxTableFor(vatTable, RULES_YEAR).values.exemptions;

/** myDATA exemption category of a listed category and VATEX code; null when the pair is not listed. */
export function myDataExemptionCode(
  categoryCode: string,
  vatexCode: string | null,
): number | null {
  const hit = exemptions().find(
    (e) => e.categoryCode === categoryCode && e.vatexCode === vatexCode,
  );
  return hit?.myDataCode ?? null;
}

export interface InboundVatExemption {
  categoryCode: VatExemptionCategory;
  vatexCode: string | null;
  reasonText: string | null;
}

/**
 * Category, VATEX code and reason text for a myDATA exemption category read
 * from a received document. Code 7 covers several art. 22 exemptions, so it
 * keeps a text. An unknown code, and the OSS codes 29 and 30, are kept as
 * outside scope (O) with the raw number, never an error.
 */
export function fromMyDataExemptionCode(code: number): InboundVatExemption {
  if (code === 7) {
    const art22 = exemptions().find((e) => e.myDataCode === 7);
    return {
      categoryCode: "E",
      vatexCode: null,
      reasonText: art22?.provision ?? "mydata:7",
    };
  }
  const hit = exemptions().find((e) => e.myDataCode === code);
  if (hit && hit.vatexCode) {
    return {
      categoryCode: hit.categoryCode,
      vatexCode: hit.vatexCode,
      reasonText: null,
    };
  }
  return { categoryCode: "O", vatexCode: null, reasonText: `mydata:${code}` };
}

/**
 * Errors that stop a document before sending: a 0% line has no reason, and
 * no reason is stored per line yet, so every 0% line is refused (AADE would
 * answer error 217).
 */
export function zeroRatedLineErrors(items: { taxRate: string }[]): string[] {
  return items.some((i) => Number(i.taxRate) === 0)
    ? [VAT_EXEMPTION_REQUIRED_MESSAGE]
    : [];
}
