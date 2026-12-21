import type { CountryHost } from "@opentab/country-kit";

/** What the myDATA calls need from core: the host port and the resolved base URL. */
export interface MyDataTransport {
  host: CountryHost;
  /** The base URL of an environment, or the operator's listed override; throws when the override is not listed. */
  baseUrl(environment: MyDataConfig["environment"]): string;
}

export interface MyDataConfig {
  aadeUserId: string;
  subscriptionKey: string;
  environment: "production" | "sandbox";
}

interface MyDataIssuer {
  vatNumber: string;
  country: string;
  branch: number;
}

interface MyDataAddress {
  postalCode: string;
  city: string;
}

export interface MyDataCounterpart {
  vatNumber: string;
  country: string;
  branch: number;
  /** Foreign counterparts only; myDATA rejects a name for a Greek one. */
  name?: string;
  address?: MyDataAddress;
}

interface MyDataInvoiceHeader {
  series: string;
  aa: string;
  issueDate: string;
  invoiceType: string;
  currency: string;
}

interface MyDataIncomeClassification {
  classificationType: string;
  classificationCategory: string;
  amount: string;
}

export interface MyDataInvoiceDetail {
  lineNumber: number;
  netValue: string;
  vatCategory: number;
  vatAmount: string;
  /** VAT exemption cause code (AADE table 8.3); mandatory when vatCategory is 7. */
  vatExemptionCategory?: number;
  incomeClassification?: MyDataIncomeClassification;
}

interface MyDataPaymentMethodDetail {
  type: number;
  amount: string;
}

interface MyDataInvoiceSummary {
  totalNetValue: string;
  totalVatAmount: string;
  totalWithheldAmount: string;
  totalFeesAmount: string;
  totalStampDutyAmount: string;
  totalOtherTaxesAmount: string;
  totalDeductionsAmount: string;
  totalGrossValue: string;
  incomeClassification?: MyDataIncomeClassification;
}

export interface MyDataInvoice {
  issuer: MyDataIssuer;
  counterpart?: MyDataCounterpart;
  invoiceHeader: MyDataInvoiceHeader;
  paymentMethods: MyDataPaymentMethodDetail[];
  invoiceDetails: MyDataInvoiceDetail[];
  invoiceSummary: MyDataInvoiceSummary;
  /** Parent MARK numbers referenced by 5.1 (Associated Credit Invoice). */
  correlatedInvoices?: string[];
}

export interface MyDataError {
  code: string;
  message: string;
}

export interface SendInvoiceResult {
  index: number;
  invoiceUid: string;
  invoiceMark: string;
  qrUrl: string;
  statusCode: "Success" | "Error";
  errors?: MyDataError[];
}

export interface MyDataDocumentType {
  code: string;
  name: string;
  nameEn: string;
  category: "income" | "credit" | "expense";
}

export interface MyDataClassification {
  code: string;
  name: string;
  nameEn: string;
}

export interface DocumentTypeParams {
  contactCountryCode: string | null;
  contactVatNumber: string | null;
  isService: boolean;
  isCreditNote: boolean;
  relatedInvoiceId: string | null;
}
