import type { LineItem } from "@/components/invoicing/line-items-builder";

export interface CurrentFormState {
  contactId: string;
  supplierName: string;
  supplierVat: string;
  supplierInvoiceNumber: string;
  expenseDate: string;
  currencyCode: string;
  description: string;
  categoryId: string;
  items: LineItem[];
  /** "Prices include VAT". A boolean, unlike the text fields above. */
  usesInclusiveTax: boolean;
}

export interface ExtractedData {
  vendorName: string | null;
  vendorVat: string | null;
  documentNumber: string | null;
  date: string | null;
  currency: string | null;
  description: string | null;
  categoryId: string | null;
  totalAmount: string | null;
  netAmount: string | null;
  vatAmount: string | null;
  lineItems: unknown[];
}

export type PreviewableFieldName =
  | "contactId"
  | "supplierName"
  | "supplierVat"
  | "supplierInvoiceNumber"
  | "expenseDate"
  | "currencyCode"
  | "description"
  | "categoryId";

export type Snapshot = Partial<{
  contactId: string;
  supplierName: string;
  supplierVat: string;
  supplierInvoiceNumber: string;
  expenseDate: string;
  currencyCode: string;
  description: string;
  categoryId: string;
  /** The switch before the read changed it. */
  usesInclusiveTax: boolean;
}>;

interface AcceptInput {
  state: CurrentFormState;
  defaultCurrency: string;
  defaultTaxRate: string;
  /** The basis `builtItems` were priced with: the switch the filled form gets. */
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

/** The receipt's number fills an empty field; a number the user typed is never replaced. */
function previewNumber(
  state: CurrentFormState,
  data: ExtractedData,
  out: {
    next: CurrentFormState;
    previewFields: Set<PreviewableFieldName>;
    snapshot: Snapshot;
  },
) {
  if (!data.documentNumber || state.supplierInvoiceNumber) return;
  out.snapshot.supplierInvoiceNumber = state.supplierInvoiceNumber;
  out.next.supplierInvoiceNumber = data.documentNumber;
  out.previewFields.add("supplierInvoiceNumber");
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

  previewNumber(state, data, { next, previewFields, snapshot });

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
    next.items = builtItems;
    if (input.usesInclusiveTax !== state.usesInclusiveTax) {
      snapshot.usesInclusiveTax = state.usesInclusiveTax;
      next.usesInclusiveTax = input.usesInclusiveTax;
    }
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
  /** The user flipped the switch themselves: Ignore leaves it. */
  inclusiveTouched?: boolean;
}

interface DiscardOutput {
  nextState: CurrentFormState;
}

/**
 * The switch goes back to what it was before the read only if the read changed
 * it, the user has not touched it since, and no line is left: a line that stays
 * was priced on the new basis, and 10.00 at 24% would turn into 12.40.
 */
function switchAfterRemoval(
  state: CurrentFormState,
  itemsLeft: readonly LineItem[],
  before: boolean | undefined,
  touched: boolean | undefined,
): boolean {
  return before !== undefined && !touched && itemsLeft.length === 0
    ? before
    : state.usesInclusiveTax;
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
    } else if (
      name === "supplierInvoiceNumber" &&
      snapshot.supplierInvoiceNumber !== undefined
    ) {
      next.supplierInvoiceNumber = snapshot.supplierInvoiceNumber;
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

  // Only the receipt's own lines go: lines the user added or edited stay.
  next.items = state.items.filter((it) => !previewLineItems.has(it.id));
  next.usesInclusiveTax = switchAfterRemoval(
    state,
    next.items,
    snapshot.usesInclusiveTax,
    input.inclusiveTouched,
  );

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

const SUPPLIER_FIELDS: readonly PreviewableFieldName[] = [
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
 * Takes name, VAT and contact out of the preview as one unit: editing one
 * reverts the other two to pre-read values, null reverts all three.
 */
export function releaseSupplierPreview(input: ReleaseSupplierInput): {
  nextState: CurrentFormState;
  previewFields: Set<PreviewableFieldName>;
  snapshot: Snapshot;
} {
  const nextState: CurrentFormState = { ...input.state };
  const previewFields = new Set(input.previewFields);
  const snapshot: Snapshot = { ...input.snapshot };
  for (const name of SUPPLIER_FIELDS) {
    if (!previewFields.has(name)) continue;
    const key = name as "contactId" | "supplierName" | "supplierVat";
    if (name !== input.edited) nextState[key] = snapshot[key] ?? "";
    previewFields.delete(name);
    delete snapshot[key];
  }
  return { nextState, previewFields, snapshot };
}

/**
 * What the attached receipt filled, as it wrote it, with the values from
 * before the read. Kept until the attachment is removed or the form is cleared.
 */
export interface ReceiptOrigin {
  fields: Set<PreviewableFieldName>;
  /** Value the read left in each filled field. */
  written: Snapshot;
  /** Value each filled field had before the read. */
  snapshot: Snapshot;
  lineItems: LineItem[];
  /** The switch before the first read that changed it. */
  usesInclusiveTaxBefore?: boolean;
}

export function emptyReceiptOrigin(): ReceiptOrigin {
  return { fields: new Set(), written: {}, snapshot: {}, lineItems: [] };
}

/** Add what a read filled. The first read of a field wins: its snapshot is what the user had. */
export function recordReceiptOrigin(
  origin: ReceiptOrigin,
  accepted: Pick<
    AcceptOutput,
    "nextState" | "previewFields" | "previewLineItems" | "snapshot"
  >,
): ReceiptOrigin {
  const written: Snapshot = {};
  for (const name of accepted.previewFields) {
    written[name] = accepted.nextState[name];
  }
  const known = new Set(origin.lineItems.map((it) => it.id));
  const added = accepted.nextState.items.filter(
    (it) => accepted.previewLineItems.has(it.id) && !known.has(it.id),
  );
  return {
    usesInclusiveTaxBefore:
      origin.usesInclusiveTaxBefore ?? accepted.snapshot.usesInclusiveTax,
    fields: new Set([...origin.fields, ...accepted.previewFields]),
    written: { ...written, ...origin.written },
    snapshot: { ...accepted.snapshot, ...origin.snapshot },
    lineItems: [...origin.lineItems, ...added],
  };
}

/**
 * Clears attachment-filled values only while they still match the read. Name,
 * VAT and contact revert together, and only if none was edited.
 */
export function removeReceiptValues(input: {
  state: CurrentFormState;
  origin: ReceiptOrigin;
  inclusiveTouched?: boolean;
}): CurrentFormState {
  const { state, origin } = input;
  const next: CurrentFormState = { ...state };
  const unchanged = (name: PreviewableFieldName) =>
    state[name] === (origin.fields.has(name) ? origin.written[name] : "");

  const supplierIntact = SUPPLIER_FIELDS.every((name) =>
    unchanged(name as PreviewableFieldName),
  );
  for (const name of origin.fields) {
    const key = name as PreviewableFieldName;
    const isSupplier = SUPPLIER_FIELDS.includes(name);
    if (isSupplier ? !supplierIntact : !unchanged(key)) continue;
    next[key] = origin.snapshot[key] ?? "";
  }

  // Only the receipt's own lines, and only while untouched; rows the user
  // added or edited stay.
  const written = new Map(origin.lineItems.map((it) => [it.id, it]));
  next.items = state.items.filter((it) => {
    const mine = written.get(it.id);
    return !mine || typedFieldsChanged(mine, it);
  });
  next.usesInclusiveTax = switchAfterRemoval(
    state,
    next.items,
    origin.usesInclusiveTaxBefore,
    input.inclusiveTouched,
  );
  return next;
}

/** What the user types in a row. Totals are recalculated, e.g. when "inclusive tax" is ticked. */
const TYPED_ITEM_FIELDS = [
  "name",
  "description",
  "quantity",
  "unitPrice",
  "unit",
  "taxRate",
  "taxCategory",
  "productId",
] as const;

function typedFieldsChanged(a: LineItem, b: LineItem): boolean {
  return TYPED_ITEM_FIELDS.some((key) => a[key] !== b[key]);
}

/**
 * The form switched to a saved contact because of the receipt's VAT. If the
 * supplier was still the receipt's, that contact is the receipt's too.
 */
export function recordVatMatch(
  origin: ReceiptOrigin,
  input: {
    before: { supplierName: string; supplierVat: string };
    match: { contactId: string; supplierName: string; supplierVat: string };
  },
): ReceiptOrigin {
  const { before, match } = input;
  const wrote = (name: "supplierName" | "supplierVat") =>
    origin.fields.has(name) ? origin.written[name] : "";
  if (
    !origin.fields.has("supplierVat") ||
    origin.fields.has("contactId") ||
    wrote("supplierName") !== before.supplierName ||
    wrote("supplierVat") !== before.supplierVat
  ) {
    return origin;
  }
  return {
    ...origin,
    fields: new Set([
      ...origin.fields,
      "contactId",
      "supplierName",
      "supplierVat",
    ]),
    written: {
      ...origin.written,
      contactId: match.contactId,
      supplierName: match.supplierName,
      supplierVat: match.supplierVat,
    },
    snapshot: { contactId: "", ...origin.snapshot },
  };
}
