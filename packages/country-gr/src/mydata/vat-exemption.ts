import { taxTableFor, vatExemptionRequiredMessage } from "@opentab/country-kit";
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

export interface ExemptLine {
  taxRate: string;
  vatCategoryCode?: string | null;
  exemptionReasonCode?: string | null;
}

/** The myDATA exemption code of a line: null when it is not 0% or has no listed reason. */
export function lineExemptionCode(line: ExemptLine): number | null {
  if (Number(line.taxRate) !== 0) return null;
  return myDataExemptionCode(
    line.vatCategoryCode ?? "",
    line.exemptionReasonCode ?? null,
  );
}

/**
 * Errors that stop a document before sending: a 0% line needs a reason that
 * has a myDATA code; AADE answers error 217 without one.
 */
export function zeroRatedLineErrors(items: ExemptLine[]): string[] {
  const numbers: number[] = [];
  items.forEach((item, index) => {
    if (Number(item.taxRate) === 0 && lineExemptionCode(item) === null) {
      numbers.push(index + 1);
    }
  });
  return numbers.length > 0 ? [vatExemptionRequiredMessage(numbers)] : [];
}
