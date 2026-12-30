import type { CountryProvider, TaxCodeMapping } from "@opentab/country-kit";

export const internationalProvider: CountryProvider = {
  code: "INTL",
  name: "International",

  capabilities: {
    taxOfficeList: false,
    eInvoicing: false,
    taxProjection: false,
    vatReport: false,
    expenseClassification: false,
  },

  vatRates: [{ rate: 0, label: "No VAT (0%)", isDefault: false }],

  validateTaxId(_taxId: string): boolean {
    return true;
  },

  getDefaultVatRate(): number {
    return 0;
  },

  mapGroupToTaxCode(_groupCode: string): TaxCodeMapping | null {
    return null;
  },

  integrations: [],
  documentTypes: [],
  requiredContactFields: [],
  lineItemExtensions: [],
  taxRegimes: [],
  numberingRules: [],
};
