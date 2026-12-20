import type { EntityType } from "@opentab/country-kit";

export interface OrgTaxSettings {
  entityType?: EntityType;
  efkaCategory?: number;
  ownerBirthDate?: string;
  isFirstYear?: boolean;
  /** How often the business files its VAT return. */
  vatPeriod?: "monthly" | "quarterly";
}
