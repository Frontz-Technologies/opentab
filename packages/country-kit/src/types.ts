import type { ZodType } from "zod";
import type {
  TaxProjectionInput,
  TaxProjectionResult,
  TaxTableMissing,
} from "./tax-projection";

export interface VatRate {
  rate: number;
  label: string;
  isDefault: boolean;
}

export interface TaxOffice {
  code: string;
  name: string;
}

export interface CompanyLookupResult {
  name: string;
  tradeName?: string;
  address?: string;
  city?: string;
  postalCode?: string;
  taxOffice?: string;
  activity?: string;
  arGemi?: string;
  companyStatus?: string;
}

interface TaxBracket {
  min: number;
  max: number;
  rate: number;
}

interface CorporateTaxRates {
  corporateRate: number;
  dividendRate: number;
  prepaymentRate: number;
}

interface SocialSecurityCategory {
  level: number;
  monthly: number;
  label: string;
}

interface SocialSecurityConfig {
  selfEmployed: {
    categories: SocialSecurityCategory[];
    defaultCategory: number;
  };
  employed: {
    employerRate: number;
    employeeRate: number;
    monthlyCap: number;
  };
}

interface DocumentTypeParams {
  contactCountryCode: string | null;
  contactVatNumber: string | null;
  isService: boolean;
  isCreditNote: boolean;
  relatedInvoiceId: string | null;
}

export interface TaxCodeMapping {
  taxCode: string;
  taxCodeLabel: string;
  eurLine?: string;
  deductibility: "full" | "partial" | "none" | "varies";
  deductibilityNote?: string;
}

interface DocumentTypeSpec {
  code: string;
  label: string;
  nature: "invoice" | "credit_note" | "debit_note" | "receipt";
}

interface RequiredContactField {
  key: string;
  label: string;
  validator?: (value: string) => boolean;
}

interface LineItemExtensionField {
  key: string;
  label: string;
  kind: "string" | "number" | "boolean" | "date";
  required?: boolean;
}

interface TaxRegime {
  code: string;
  label: string;
  appliesTo: "issuer" | "counterpart" | "both";
}

interface NumberingRule {
  kind: "series" | "branch" | "prefix";
  label: string;
  pattern?: string;
  required?: boolean;
}

export interface IntegrationValidateResult {
  ok: boolean;
  errors?: string[];
}

export interface IntegrationInvoiceInput {
  orgId: string;
  orgTaxId: string | null;
  invoice: {
    id: string;
    invoiceNumber: string;
    issueDate: string;
    currencyCode: string;
    subtotal: string;
    taxAmount: string;
    total: string;
    contactVatNumber: string | null;
    contactName: string;
    /** ISO 3166-1 alpha-2 from the live contact; null when the contact has none. */
    contactCountryCode: string | null;
    contactPostalCode: string | null;
    contactCity: string | null;
  };
  items: Array<{
    id: string;
    sortOrder: number;
    lineTotal: string;
    taxRate: string;
    taxAmount: string;
    /** VAT category of the line (UNCL 5305: S, E, G, K, O, AE, Z); absent when the document does not store one. */
    vatCategoryCode?: string | null;
    /** VATEX code of the exemption reason. */
    exemptionReasonCode?: string | null;
    unit: string | null;
  }>;
  credentials: unknown;
}

// Mirrors IntegrationInvoiceInput plus the original invoice reference plugins
// need (myDATA: parent MARK number).
export interface IntegrationCreditNoteInput {
  orgId: string;
  orgTaxId: string | null;
  creditNote: {
    id: string;
    creditNoteNumber: string;
    issueDate: string;
    currencyCode: string;
    subtotal: string;
    taxAmount: string;
    total: string;
    contactVatNumber: string | null;
    contactName: string;
    /** ISO 3166-1 alpha-2 from the live contact; null when the contact has none. */
    contactCountryCode: string | null;
    contactPostalCode: string | null;
    contactCity: string | null;
    reason: string;
  };
  /** Original invoice this credit note references; null for standalone credits. */
  parentInvoice: {
    id: string;
    invoiceNumber: string | null;
    /** The authority's id of the parent, when core read it from the confirmed attempt. */
    externalId?: string | null;
  } | null;
  items: Array<{
    id: string;
    sortOrder: number;
    lineTotal: string;
    taxRate: string;
    taxAmount: string;
    /** VAT category of the line (UNCL 5305: S, E, G, K, O, AE, Z); absent when the document does not store one. */
    vatCategoryCode?: string | null;
    /** VATEX code of the exemption reason. */
    exemptionReasonCode?: string | null;
    unit: string | null;
  }>;
  credentials: unknown;
}

export interface IntegrationSubmitResult {
  ok: boolean;
  externalId?: string;
  qrUrl?: string;
  errorCode?: string;
  errorMessage?: string;
  requestPayload?: unknown;
  responsePayload?: unknown;
}

/**
 * Error code of a send that may have reached the authority: it timed out,
 * dropped, got a 5xx or an unreadable reply. A retry must ask first.
 */
export const SEND_UNCLEAR_CODE = "SEND_UNCLEAR";

/** Answer of `findSent`: is this invoice already at the authority? */
export type FindSentResult =
  | {
      state: "found";
      externalId: string;
      qrUrl?: string;
      /** Document type the integration would have sent, for the stored row. */
      documentType?: string;
    }
  | { state: "not_found" }
  | {
      state: "unknown";
      /** Asking again cannot settle it (another document type, more pages than are read): a person must check. */
      stuck?: true;
    };

interface IntegrationStatusResult {
  status: "pending" | "submitted" | "confirmed" | "failed" | "cancelled";
  detail?: string;
}

interface IntegrationSettingsPage {
  slug: string;
  component: string;
}

/** "continue" is the follow-up of a run that stopped at its page cap. */
export type IntegrationSyncTrigger = "schedule" | "manual" | "continue";

export interface IntegrationSyncResult {
  status: string;
  /** The run stopped early: core queues a follow-up. */
  more?: boolean;
}

/** A pull the worker runs for an organisation that has this integration on. */
export interface IntegrationSync {
  /** Time between scheduled runs, at least one minute. */
  everyMs: number;
  /**
   * One run. A failure that a retry cannot fix throws BullMQ's
   * UnrecoverableError; any other throw is retried. Returns
   * `credentials_removed` when the credential is gone, so core stops the
   * schedule.
   */
  run(
    orgId: string,
    trigger: IntegrationSyncTrigger,
  ): Promise<IntegrationSyncResult>;
}

export interface Integration {
  kind: string;
  label: string;
  description?: string;

  // Credential lifecycle (Phase 3 wires a generic settings form)
  requiresCredentials?: boolean;
  /** Runtime-validated shape of config_json. Parsed server-side on save. */
  configSchema?: ZodType;
  /**
   * Fields listed here stay plaintext; everything else is encrypted by default,
   * so a new field is safe if unlisted.
   */
  publicFields?: string[];
  /** Hosts this integration may call over HTTPS (port 443). The host port refuses any other. */
  outboundHosts?: string[];
  validateCredentials?(
    credentials: unknown,
    ctx: { orgId: string },
  ): Promise<IntegrationValidateResult>;

  // Invoice flow
  validate?(input: IntegrationInvoiceInput): Promise<IntegrationValidateResult>;
  submit?(input: IntegrationInvoiceInput): Promise<IntegrationSubmitResult>;
  /**
   * Asks the authority whether this invoice was already accepted. Read-only.
   * `not_found` only when the answer is complete; any doubt is `unknown`.
   */
  findSent?(input: IntegrationInvoiceInput): Promise<FindSentResult>;
  /** The shape of an id this authority hands out (myDATA: a MARK). A person's answer about a send is refused when it does not fit. */
  externalIdPattern?: RegExp;
  /**
   * A non-secret identity of the account these credentials send as (the
   * environment and a keyed hash of the user), stored with an attempt. A lookup
   * under another account cannot say "not found". Null when it cannot tell.
   */
  accountOf?(credentials: unknown): string | null;

  // Separate from submit() so the invoice path stays untouched; merge into
  // submitDocument() when a third doc type lands.
  submitCreditNote?(
    input: IntegrationCreditNoteInput,
  ): Promise<IntegrationSubmitResult>;
  cancel?(ctx: {
    externalId: string;
    orgId: string;
    credentials: unknown;
  }): Promise<IntegrationSubmitResult>;
  getStatus?(ctx: {
    externalId: string;
    orgId: string;
    credentials: unknown;
  }): Promise<IntegrationStatusResult>;

  // PDF composition (iterated by the invoice PDF renderer in Phase 3)
  renderOnPdf?(ctx: {
    invoice: { invoiceNumber: string };
    submission: { externalId: string | null; qrUrl: string | null };
  }): string | Promise<string>;

  settingsPage?: IntegrationSettingsPage;

  /** Scheduled pull from the provider; core runs it per organisation. */
  sync?: IntegrationSync;

  /**
   * Called after credentials were saved or removed, from the generic
   * settings actions. Must not throw: a failure here never fails a save.
   */
  onCredentialsSaved?: (orgId: string) => Promise<void>;
  onCredentialsRemoved?: (orgId: string) => Promise<void>;
}

export interface CountryProvider {
  code: string;
  name: string;
  /** IANA zone used for "today" when a user has not saved a time zone. */
  defaultTimeZone?: string;

  capabilities: {
    taxOfficeList: boolean;
    eInvoicing: boolean;
    taxProjection: boolean;
    vatReport: boolean;
    expenseClassification: boolean;
  };

  vatRates: VatRate[];
  taxOffices?: TaxOffice[];

  validateTaxId(taxId: string): boolean;
  getDefaultVatRate(): number;

  // E-Invoicing (Phase 4)
  resolveDocumentType?(params: DocumentTypeParams): string;
  resolveClassification?(
    documentType: string,
    isService: boolean,
  ): { category: string; type: string };

  // Expense classification (Phase 5+)
  mapGroupToTaxCode?(groupCode: string): TaxCodeMapping | null;

  // Tax projection (Phase 6)
  /** The first tax table with no entry for `year`, or null when all cover it. */
  missingTaxTable?(year: number): Omit<TaxTableMissing, "error"> | null;
  calculateTax?(
    input: TaxProjectionInput,
  ): TaxProjectionResult | TaxTableMissing;

  // Tax data (Phase 4 defines, Phase 6 uses)
  incomeTaxBrackets?: TaxBracket[];
  corporateTax?: CorporateTaxRates;
  socialSecurity?: SocialSecurityConfig;

  /** The one tax year the rates above are for, and when an accountant last checked them. */
  taxRules?: { year: number; reviewedOn: string | null };

  // Country plugin surface (Phase 1 foundation — populated per-provider in Phase 2+)
  integrations: Integration[];
  documentTypes: DocumentTypeSpec[];
  requiredContactFields: RequiredContactField[];
  lineItemExtensions: LineItemExtensionField[];
  taxRegimes: TaxRegime[];
  numberingRules: NumberingRule[];

  aiContext?(ctx: { orgId: string }): Promise<string>;
}
