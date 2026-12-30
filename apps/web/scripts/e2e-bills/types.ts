/** One purchase a spec needs on screen. A minus `net` is a supplier credit. */
export type E2eBill = {
  supplier: string;
  supplierTaxId?: string;
  number?: string;
  date: string;
  net: string;
  vat?: string;
  /** Default: 24 when there is VAT, else 0. */
  rate?: string;
  origin?: "manual" | "integration" | "mailbox" | "import";
  /** `sha256` is one hex letter, repeated; no two files of a seed share it. */
  file?: { storageKey: string; name: string; sha256: string };
};

export type E2eOwner = { email: string } | { orgId: string };
