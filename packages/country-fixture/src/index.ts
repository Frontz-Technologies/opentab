import { defineCountry, type Integration } from "@opentab/country-kit";

/** Test integration: a sync-style kind with no network calls. */
const zzSync: Integration = {
  kind: "zz-sync",
  label: "ZZ Sync",
  description: "Fixture integration for the country contract test.",
  requiresCredentials: false,
  outboundHosts: ["sync.zz.example"],
};

/** A fictional country. Registering it must need no change in core. */
export const fixtureCountry = defineCountry({
  code: "ZZ",
  name: "Fixtureland",
  capabilities: {
    taxOfficeList: false,
    eInvoicing: false,
    taxProjection: false,
    vatReport: false,
    expenseClassification: false,
  },
  vatRates: [{ rate: 10, label: "Standard (10%)", isDefault: true }],
  validateTaxId: (taxId: string) => /^ZZ\d{6}$/.test(taxId),
  getDefaultVatRate: () => 10,
  integrations: [zzSync],
  documentTypes: [],
  requiredContactFields: [],
  lineItemExtensions: [],
  taxRegimes: [],
  numberingRules: [],
});
