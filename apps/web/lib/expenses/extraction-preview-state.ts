import type { LineItem } from "@/components/invoicing/line-items-builder";

export interface CurrentFormState {
  contactId: string;
  supplierName: string;
  supplierVat: string;
  expenseDate: string;
  currencyCode: string;
  description: string;
  categoryId: string;
  items: LineItem[];
}

export interface ExtractedData {
  vendorName: string | null;
  vendorVat: string | null;
  date: string | null;
  currency: string | null;
  description: string | null;
  categoryId: string | null;
  totalAmount: string | null;
  lineItems: unknown[];
}

export type PreviewableFieldName =
  | "contactId"
  | "supplierName"
  | "supplierVat"
  | "expenseDate"
  | "currencyCode"
  | "description"
  | "categoryId";

export type Snapshot = Partial<{
  contactId: string;
  supplierName: string;
  supplierVat: string;
  expenseDate: string;
  currencyCode: string;
  description: string;
  categoryId: string;
  items: LineItem[];
}>;

interface AcceptInput {
  state: CurrentFormState;
  defaultCurrency: string;
  defaultTaxRate: string;
  usesInclusiveTax: boolean;
  supplierMatch: { contactId: string } | null;
  data: ExtractedData;
  builtItems: LineItem[];
  /** Date and currency the user changed. Both start with a value, so an empty check cannot tell whether the user set them. */
  userSet?: { date?: boolean; currency?: boolean };
}

interface AcceptOutput {
  nextState: CurrentFormState;
  previewFields: Set<PreviewableFieldName>;
  previewLineItems: Set<string>;
  snapshot: Snapshot;
}

type UserSet = NonNullable<AcceptInput["userSet"]>;

function canFillDate(state: CurrentFormState, userSet: UserSet): boolean {
  return !userSet.date || !state.expenseDate;
}

function canFillCurrency(
  state: CurrentFormState,
  defaultCurrency: string,
  userSet: UserSet,
): boolean {
  return state.currencyCode === defaultCurrency && !userSet.currency;
}

export function acceptExtractionPreview(input: AcceptInput): AcceptOutput {
  const { state, defaultCurrency, supplierMatch, data, builtItems } = input;
  const userSet = input.userSet ?? {};

  const next: CurrentFormState = { ...state };
  const previewFields = new Set<PreviewableFieldName>();
  const previewLineItems = new Set<string>();
  const snapshot: Snapshot = {};

  // Contact, name and VAT are one unit: a value in any of them means the
  // user already named the supplier, so the read changes none of the three.
  const supplierEmpty =
    !state.contactId && !state.supplierName && !state.supplierVat;

  if (supplierEmpty) {
    if (supplierMatch) {
      snapshot.contactId = state.contactId;
      next.contactId = supplierMatch.contactId;
      previewFields.add("contactId");
    } else {
      if (data.vendorName) {
        snapshot.supplierName = state.supplierName;
        next.supplierName = data.vendorName;
        previewFields.add("supplierName");
      }
      if (data.vendorVat) {
        snapshot.supplierVat = state.supplierVat;
        next.supplierVat = data.vendorVat;
        previewFields.add("supplierVat");
      }
    }
  }

  if (data.date && canFillDate(state, userSet)) {
    snapshot.expenseDate = state.expenseDate;
    next.expenseDate = data.date;
    previewFields.add("expenseDate");
  }

  if (data.currency && canFillCurrency(state, defaultCurrency, userSet)) {
    snapshot.currencyCode = state.currencyCode;
    next.currencyCode = data.currency;
    previewFields.add("currencyCode");
  }

  if (data.description && !state.description) {
    snapshot.description = state.description;
    next.description = data.description;
    previewFields.add("description");
  }

  if (data.categoryId && !state.categoryId) {
    snapshot.categoryId = state.categoryId;
    next.categoryId = data.categoryId;
    previewFields.add("categoryId");
  }

  if (state.items.length === 0 && builtItems.length > 0) {
    snapshot.items = state.items;
    next.items = builtItems;
    for (const item of builtItems) {
      previewLineItems.add(item.id);
    }
  }

  return { nextState: next, previewFields, previewLineItems, snapshot };
}

interface DiscardInput {
  state: CurrentFormState;
  previewFields: Set<PreviewableFieldName>;
  previewLineItems: Set<string>;
  snapshot: Snapshot;
}

interface DiscardOutput {
  nextState: CurrentFormState;
}

export function discardPreview(input: DiscardInput): DiscardOutput {
  const { state, previewFields, previewLineItems, snapshot } = input;
  const next: CurrentFormState = { ...state };

  for (const name of previewFields) {
    if (name === "contactId" && snapshot.contactId !== undefined) {
      next.contactId = snapshot.contactId;
    } else if (name === "supplierName" && snapshot.supplierName !== undefined) {
      next.supplierName = snapshot.supplierName;
    } else if (name === "supplierVat" && snapshot.supplierVat !== undefined) {
      next.supplierVat = snapshot.supplierVat;
    } else if (name === "expenseDate" && snapshot.expenseDate !== undefined) {
      next.expenseDate = snapshot.expenseDate;
    } else if (name === "currencyCode" && snapshot.currencyCode !== undefined) {
      next.currencyCode = snapshot.currencyCode;
    } else if (name === "description" && snapshot.description !== undefined) {
      next.description = snapshot.description;
    } else if (name === "categoryId" && snapshot.categoryId !== undefined) {
      next.categoryId = snapshot.categoryId;
    }
  }

  if (previewLineItems.size > 0) {
    if (snapshot.items !== undefined) {
      next.items = snapshot.items;
    } else {
      next.items = state.items.filter((it) => !previewLineItems.has(it.id));
    }
  }

  return { nextState: next };
}

interface ExitFieldInput {
  name: PreviewableFieldName;
  previewFields: Set<PreviewableFieldName>;
  snapshot: Snapshot;
}

interface ExitFieldOutput {
  previewFields: Set<PreviewableFieldName>;
  snapshot: Snapshot;
}

export function exitFieldPreview(input: ExitFieldInput): ExitFieldOutput {
  const previewFields = new Set(input.previewFields);
  previewFields.delete(input.name);
  const snapshot: Snapshot = { ...input.snapshot };
  delete snapshot[input.name];
  return { previewFields, snapshot };
}

interface ExitItemInput {
  id: string;
  previewLineItems: Set<string>;
}

interface ExitItemOutput {
  previewLineItems: Set<string>;
}

export function exitItemPreview(input: ExitItemInput): ExitItemOutput {
  const previewLineItems = new Set(input.previewLineItems);
  previewLineItems.delete(input.id);
  return { previewLineItems };
}

const SUPPLIER_FIELDS: PreviewableFieldName[] = [
  "contactId",
  "supplierName",
  "supplierVat",
];

interface ReleaseSupplierInput {
  state: CurrentFormState;
  edited: PreviewableFieldName | null;
  previewFields: Set<PreviewableFieldName>;
  snapshot: Snapshot;
}

/**
 * The user gave the supplier name, VAT or contact a value while the receipt
 * preview was open. The three are one unit, so the receipt's other two go
 * back to what they were before the read.
 */
export function releaseSupplierPreview(input: ReleaseSupplierInput): {
  nextState: CurrentFormState;
  previewFields: Set<PreviewableFieldName>;
  snapshot: Snapshot;
  released: PreviewableFieldName[];
} {
  const nextState: CurrentFormState = { ...input.state };
  const previewFields = new Set(input.previewFields);
  const snapshot: Snapshot = { ...input.snapshot };
  const released: PreviewableFieldName[] = [];
  for (const name of SUPPLIER_FIELDS) {
    if (!previewFields.has(name)) continue;
    const key = name as "contactId" | "supplierName" | "supplierVat";
    if (name !== input.edited) nextState[key] = snapshot[key] ?? "";
    previewFields.delete(name);
    delete snapshot[key];
    released.push(name);
  }
  return { nextState, previewFields, snapshot, released };
}

/** Where the values that came from the attached receipt sit, until the user changes them. */
export interface ReceiptOrigin {
  fields: Set<PreviewableFieldName>;
  lineItems: Set<string>;
  snapshot: Snapshot;
}

export function emptyReceiptOrigin(): ReceiptOrigin {
  return { fields: new Set(), lineItems: new Set(), snapshot: {} };
}

/** Add what a read filled. The first snapshot of a field wins: it is what the user had. */
export function recordReceiptOrigin(
  origin: ReceiptOrigin,
  accepted: Pick<
    AcceptOutput,
    "previewFields" | "previewLineItems" | "snapshot"
  >,
): ReceiptOrigin {
  return {
    fields: new Set([...origin.fields, ...accepted.previewFields]),
    lineItems: new Set([...origin.lineItems, ...accepted.previewLineItems]),
    snapshot: { ...accepted.snapshot, ...origin.snapshot },
  };
}

/** The attachment is gone: clear what it filled and the user has not changed since. */
export function removeReceiptValues(input: {
  state: CurrentFormState;
  origin: ReceiptOrigin;
}): CurrentFormState {
  // Without a saved item list, only the receipt's own lines are removed.
  const snapshot: Snapshot = { ...input.origin.snapshot };
  delete snapshot.items;
  return discardPreview({
    state: input.state,
    previewFields: input.origin.fields,
    previewLineItems: input.origin.lineItems,
    snapshot,
  }).nextState;
}
