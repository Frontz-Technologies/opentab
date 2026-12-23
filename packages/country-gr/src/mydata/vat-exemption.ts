import {
  VAT_EXEMPTION_REQUIRED_MESSAGE,
  taxTableFor,
} from "@opentab/country-kit";
import { vatExemptionsTable, type VatExemptionCategory } from "../tax-tables";
import { RULES_YEAR } from "../tax-calculator";

const table = () => taxTableFor(vatExemptionsTable, RULES_YEAR).values;
const exemptions = () => table().exemptions;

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
 * from a received document, by the group of the code in the official list.
 * Code 7 covers several art. 22 exemptions, so it keeps a text. A listed code
 * with a VATEX code gives it. The OSS and IOSS codes are outside scope (O). Any
 * other code, listed or not, is exempt (E) with the raw `mydata:<n>`, never an error.
 */
export function fromMyDataExemptionCode(code: number): InboundVatExemption {
  const raw = `mydata:${code}`;
  const group = table().myDataCodes.find((c) => c.code === code)?.group;
  if (group === "oss") {
    return { categoryCode: "O", vatexCode: null, reasonText: raw };
  }
  if (group === "listed" && code === 7) {
    const art22 = exemptions().find((e) => e.myDataCode === 7);
    return {
      categoryCode: "E",
      vatexCode: null,
      reasonText: art22?.provision ?? raw,
    };
  }
  const hit =
    group === "listed"
      ? exemptions().find((e) => e.myDataCode === code && e.vatexCode)
      : undefined;
  if (hit) {
    return {
      categoryCode: hit.categoryCode,
      vatexCode: hit.vatexCode,
      reasonText: null,
    };
  }
  return { categoryCode: "E", vatexCode: null, reasonText: raw };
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
