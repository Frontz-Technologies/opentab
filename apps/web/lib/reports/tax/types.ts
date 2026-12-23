import type { EntityType } from "@opentab/country-kit";

export interface OrgTaxSettings {
  entityType?: EntityType;
  efkaCategory?: number;
  ownerBirthDate?: string;
  businessStartYear?: number;
  formedByConversionOrMerger?: boolean;
  /** How often the business files its VAT return. */
  vatPeriod?: "monthly" | "quarterly";
}
