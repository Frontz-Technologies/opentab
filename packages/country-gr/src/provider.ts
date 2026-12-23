import {
  taxTableFor,
  defineCountry,
  type CountryProvider,
  type TaxOffice,
  type TaxCodeMapping,
} from "@opentab/country-kit";
import {
  calculateGreekTax,
  incomeTaxBands,
  missingGreekTaxTable,
  RULES_YEAR,
} from "./tax-calculator";
import { resolveClassification } from "./mydata/classification-codes";
import { resolveDocumentType } from "./mydata/document-types";
import {
  corporateTable,
  employedRatesFor,
  socialSecurityTable,
  vatTable,
} from "./tax-tables";

/** The provider config needs the employed rates, so a rules year without them fails loudly. */
function socialSecurityConfig(year: number) {
  const { selfEmployed } = taxTableFor(socialSecurityTable, year).values;
  const employed = employedRatesFor(year);
  if ("error" in employed) {
    throw new Error(`No employed contribution rates stored for ${year}`);
  }
  return { selfEmployed, employed };
}

const greekTaxOffices: TaxOffice[] = [
  { code: "1101", name: "Α' Αθηνών" },
  { code: "1104", name: "Δ' Αθηνών" },
  { code: "1105", name: "Ε' Αθηνών" },
  { code: "1106", name: "ΣΤ' Αθηνών" },
  { code: "1110", name: "Ι' Αθηνών" },
  { code: "1113", name: "ΙΓ' Αθηνών" },
  { code: "1114", name: "ΙΔ' Αθηνών" },
  { code: "1120", name: "Κ' Αθηνών" },
  { code: "1129", name: "ΦΑΕ Αθηνών" },
  { code: "1131", name: "Α' Πειραιά" },
  { code: "1132", name: "Β' Πειραιά" },
  { code: "1133", name: "Γ' Πειραιά" },
  { code: "1134", name: "Δ' Πειραιά" },
  { code: "1135", name: "Ε' Πειραιά" },
  { code: "1136", name: "ΦΑΕ Πειραιά" },
  { code: "1150", name: "Α' Θεσσαλονίκης" },
  { code: "1151", name: "Β' Θεσσαλονίκης" },
  { code: "1152", name: "Γ' Θεσσαλονίκης" },
  { code: "1153", name: "Δ' Θεσσαλονίκης" },
  { code: "1154", name: "Ε' Θεσσαλονίκης" },
  { code: "1155", name: "ΦΑΕ Θεσσαλονίκης" },
  { code: "1201", name: "Αγίου Νικολάου" },
  { code: "1203", name: "Αλεξανδρούπολης" },
  { code: "1206", name: "Αμαλιάδας" },
  { code: "1210", name: "Άρτας" },
  { code: "1215", name: "Βέροιας" },
  { code: "1216", name: "Βόλου" },
  { code: "1220", name: "Δράμας" },
  { code: "1223", name: "Ζακύνθου" },
  { code: "1225", name: "Ηρακλείου" },
  { code: "1228", name: "Θηβών" },
  { code: "1230", name: "Ιωαννίνων" },
  { code: "1232", name: "Καβάλας" },
  { code: "1234", name: "Καλαμάτας" },
  { code: "1236", name: "Καρδίτσας" },
  { code: "1238", name: "Καστοριάς" },
  { code: "1240", name: "Κατερίνης" },
  { code: "1242", name: "Κέρκυρας" },
  { code: "1244", name: "Κιλκίς" },
  { code: "1246", name: "Κοζάνης" },
  { code: "1248", name: "Κομοτηνής" },
  { code: "1250", name: "Κορίνθου" },
  { code: "1254", name: "Λαμίας" },
  { code: "1256", name: "Λάρισας" },
  { code: "1258", name: "Λευκάδας" },
  { code: "1262", name: "Μυτιλήνης" },
  { code: "1265", name: "Ξάνθης" },
  { code: "1268", name: "Πατρών" },
  { code: "1272", name: "Πύργου" },
  { code: "1274", name: "Ρεθύμνου" },
  { code: "1276", name: "Ρόδου" },
  { code: "1278", name: "Σάμου" },
  { code: "1280", name: "Σερρών" },
  { code: "1285", name: "Τρικάλων" },
  { code: "1287", name: "Τρίπολης" },
  { code: "1290", name: "Χαλκίδας" },
  { code: "1292", name: "Χανίων" },
  { code: "1295", name: "Χίου" },
  { code: "1161", name: "Αγίων Αναργύρων" },
  { code: "1162", name: "Αιγάλεω" },
  { code: "1163", name: "Αμαρουσίου" },
  { code: "1164", name: "Γλυφάδας" },
  { code: "1165", name: "Ελευσίνας" },
  { code: "1167", name: "Κηφισιάς" },
  { code: "1168", name: "Νέας Ιωνίας" },
  { code: "1170", name: "Παλλήνης" },
  { code: "1171", name: "Χαλανδρίου" },
  { code: "1172", name: "Χολαργού" },
];

/** "0k-10k 9%, 10k-20k 20%, ..., 60k+ 44%", built from the table. */
function describeBrackets(): string {
  const bands = incomeTaxBands(RULES_YEAR);
  return bands
    .map((b, i) => {
      const from = i === 0 ? 0 : bands[i - 1].max;
      const rate = `${Math.round(b.rate * 100)}%`;
      return b.max === Infinity
        ? `${from / 1000}k+ ${rate}`
        : `${from / 1000}k-${b.max / 1000}k ${rate}`;
    })
    .join(", ");
}

const GREEK_GROUP_TAX_MAP: Record<string, TaxCodeMapping> = {
  rent: {
    taxCode: "E3_585_003",
    taxCodeLabel: "Ενοίκια",
    deductibility: "full",
  },
  utilities: {
    taxCode: "E3_585_007",
    taxCodeLabel: "Ύδρευση - Τηλεπικοινωνίες - Ηλεκτρικό",
    deductibility: "full",
  },
  telecom: {
    taxCode: "E3_585_007",
    taxCodeLabel: "Ύδρευση - Τηλεπικοινωνίες - Ηλεκτρικό",
    deductibility: "full",
    deductibilityNote: "50-75% if mixed personal use",
  },
  office_supplies: {
    taxCode: "E3_585_001",
    taxCodeLabel: "Αναλώσιμα",
    deductibility: "full",
  },
  software: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "full",
  },
  hardware: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "full",
    deductibilityNote: "Over EUR 1,500 net: depreciated",
  },
  professional_services: {
    taxCode: "E3_585_004",
    taxCodeLabel: "Ενοίκια - leasing",
    deductibility: "full",
  },
  marketing: {
    taxCode: "E3_585_010",
    taxCodeLabel: "Διαφήμιση - προβολή",
    deductibility: "full",
  },
  travel: {
    taxCode: "E3_585_009",
    taxCodeLabel: "Έξοδα ταξιδιών",
    deductibility: "full",
  },
  transport: {
    taxCode: "E3_585_008",
    taxCodeLabel: "Μεταφορικά",
    deductibility: "full",
  },
  insurance: {
    taxCode: "E3_585_005",
    taxCodeLabel: "Ασφάλιστρα",
    deductibility: "full",
  },
  meals_entertainment: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "partial",
    deductibilityNote: "Deductible if business-related, entertainment limited",
  },
  bank_fees: {
    taxCode: "E3_585_011",
    taxCodeLabel: "Τραπεζικά έξοδα",
    deductibility: "full",
  },
  training: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "full",
  },
  taxes_contributions: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "varies",
    deductibilityNote: "EFKA deductible, income tax NOT deductible",
  },
  other: {
    taxCode: "E3_585_016",
    taxCodeLabel: "Λοιπά έξοδα",
    deductibility: "varies",
  },
};

/**
 * The Greek provider without its integrations: those still live in core
 * until they move into this package.
 */
export const greekProvider: CountryProvider = defineCountry({
  code: "GR",
  name: "Greece",
  defaultTimeZone: "Europe/Athens",

  capabilities: {
    taxOfficeList: true,
    eInvoicing: true,
    taxProjection: true,
    vatReport: true,
    expenseClassification: true,
  },

  vatRates: taxTableFor(vatTable, RULES_YEAR).values.rates,

  taxOffices: greekTaxOffices,

  resolveDocumentType,
  resolveClassification,

  validateTaxId(taxId: string): boolean {
    const cleaned = taxId.replace(/\s/g, "");
    return /^\d{9}$/.test(cleaned);
  },

  getDefaultVatRate(): number {
    return 24;
  },

  mapGroupToTaxCode(groupCode: string): TaxCodeMapping | null {
    return GREEK_GROUP_TAX_MAP[groupCode] ?? null;
  },

  calculateTax: calculateGreekTax,
  missingTaxTable: missingGreekTaxTable,

  incomeTaxBrackets: incomeTaxBands(RULES_YEAR),
  corporateTax: taxTableFor(corporateTable, RULES_YEAR).values,
  socialSecurity: socialSecurityConfig(RULES_YEAR),
  // Table entries carry their own sources and review dates; this label stays
  // "unreviewed" until an accountant checks the figures.
  taxRules: { year: RULES_YEAR, reviewedOn: null },

  integrations: [],
  documentTypes: [],
  requiredContactFields: [],
  lineItemExtensions: [],
  taxRegimes: [],
  numberingRules: [],

  aiContext: async () =>
    [
      "Greek Tax Context",
      "- VAT rates: Standard 24%, Reduced 13%, Super-reduced 6%",
      `- Income tax brackets (2026): ${describeBrackets()}`,
      "- Tax prepayment may apply to freelancers and companies.",
    ].join("\n"),
});
