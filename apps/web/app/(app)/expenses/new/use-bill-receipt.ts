"use client";

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { buildAutofilledLineItems } from "@/lib/expenses/autofill-line-items";
import {
  acceptExtractionPreview,
  discardPreview,
  emptyReceiptOrigin,
  exitFieldPreview,
  exitItemPreview,
  recordReceiptOrigin,
  recordVatMatch,
  releaseSupplierPreview,
  removeReceiptValues,
  type PreviewableFieldName,
  type Snapshot,
} from "@/lib/expenses/extraction-preview-state";
import { decidePriceBasis } from "@/lib/expenses/price-basis";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { checkBillMatch } from "../bill-actions";
import { uploadReceipt, type UploadedReceipt } from "../bill-receipt-actions";
import type { MatchView } from "../match-view";
import { identityOfFields, type BillFields } from "./form-values";

/** The fields the person set themselves; a read leaves those alone. */
export interface Touched {
  date: boolean;
  currency: boolean;
  inclusive: boolean;
}

/** What the read document printed, while lines of that read are in the form. */
export interface Printed {
  totalAmount: string | null;
  vatAmount: string | null;
  currency: string | null;
  linesRead: boolean;
  /** The lines of this read whose rate the document did not show. */
  unratedIds: Set<string>;
  refusedDismissed: boolean;
}

type ReceiptField = "number" | "date" | "currency" | "party" | "amount" | "vat";
type Plan = NonNullable<ReturnType<typeof planAutofill>>;

/** The form as filling in the receipt would leave it; nothing is changed. */
function planAutofill(
  result: UploadedReceipt,
  cur: BillFields,
  touched: Touched,
  baseCurrency: string,
) {
  const data = result.extractedData;
  if (!data) return null;
  // The read decides the switch only while it fills the lines and the user has
  // not set it; "unclear" leaves it as it is.
  const fills =
    cur.items.length === 0 && (data.lineItems.length > 0 || data.totalAmount);
  const basis =
    fills && !touched.inclusive
      ? decidePriceBasis({
          lines: data.lineItems,
          totalAmount: data.totalAmount,
          netAmount: data.netAmount,
          vatAmount: data.vatAmount,
        })
      : "unclear";
  const inclusive =
    basis === "unclear" ? cur.usesInclusiveTax : basis === "inclusive";
  // An unread total makes no line: the form stays empty, never 0.00.
  const builtItems = fills
    ? buildAutofilledLineItems({
        lineItems: data.lineItems,
        totalAmount: data.totalAmount,
        description: data.description,
        usesInclusiveTax: inclusive,
      })
    : [];
  return acceptExtractionPreview({
    state: cur,
    defaultCurrency: baseCurrency,
    usesInclusiveTax: inclusive,
    supplierMatch: result.supplierMatch,
    data,
    builtItems,
    userSet: { date: touched.date, currency: touched.currency },
  });
}

/** The differences whose value the receipt gave, not the user. */
function receiptFieldsOf(plan: Plan): ReceiptField[] {
  const filled = plan.previewFields;
  const lines = plan.previewLineItems.size > 0;
  const party =
    filled.has("supplierName") ||
    filled.has("supplierVat") ||
    filled.has("contactId");
  return [
    filled.has("supplierInvoiceNumber") && "number",
    filled.has("expenseDate") && "date",
    filled.has("currencyCode") && "currency",
    party && "party",
    lines && "amount",
    lines && "vat",
  ].filter(Boolean) as ReceiptField[];
}

const readSomething = (data: UploadedReceipt["extractedData"]) =>
  !!data &&
  !!(
    data.vendorName ||
    data.totalAmount ||
    data.date ||
    data.categoryId ||
    data.lineItems.length > 0
  );

/** Which values of the form are a preview of the receipt, until the person keeps or changes them. */
function usePreview(
  fields: BillFields,
  setFields: Dispatch<SetStateAction<BillFields>>,
) {
  const [previewFields, setPreviewFields] = useState(
    new Set<PreviewableFieldName>(),
  );
  const [previewLines, setPreviewLines] = useState(new Set<string>());
  const [snapshot, setSnapshot] = useState<Snapshot>({});

  return {
    previewFields,
    previewLines,
    snapshot,
    show(plan: Plan) {
      setPreviewFields(plan.previewFields);
      setPreviewLines(plan.previewLineItems);
      setSnapshot(plan.snapshot);
    },
    clear() {
      setPreviewFields(new Set());
      setPreviewLines(new Set());
      setSnapshot({});
    },
    /** The person changed a field: it is theirs, not the receipt's. */
    release(name: PreviewableFieldName) {
      if (!previewFields.has(name)) return;
      const next = exitFieldPreview({ name, previewFields, snapshot });
      setPreviewFields(next.previewFields);
      setSnapshot(next.snapshot);
    },
    releaseLine(id: string) {
      if (!previewLines.has(id)) return;
      setPreviewLines(
        exitItemPreview({ id, previewLineItems: previewLines })
          .previewLineItems,
      );
    },
    // Supplier name, VAT and contact are one unit: once the user gives one a
    // value, the receipt's other two leave the preview and revert.
    releaseSupplier(edited: "supplierName" | "supplierVat" | null) {
      const result = releaseSupplierPreview({
        state: fields,
        edited,
        previewFields,
        snapshot,
      });
      setFields((cur) => ({
        ...cur,
        contactId: result.nextState.contactId,
        supplierName: result.nextState.supplierName,
        supplierVat: result.nextState.supplierVat,
      }));
      setPreviewFields(result.previewFields);
      setSnapshot(result.snapshot);
    },
  };
}

/** The panel for an expense the form would match once the receipt is in it. */
async function matchOf(
  result: UploadedReceipt,
  cur: BillFields,
  touched: Touched,
  context: { attemptId: string; baseCurrency: string },
) {
  const plan = planAutofill(result, cur, touched, context.baseCurrency);
  if (!plan) return null;
  const next = { ...cur, ...plan.nextState };
  try {
    const view = await checkBillMatch({
      kind: "bill",
      attemptId: context.attemptId,
      contactId: next.contactId || null,
      supplierName: next.supplierName,
      supplierTaxId: next.supplierVat,
      number: next.supplierInvoiceNumber,
      issueDate: next.expenseDate,
      currencyCode: next.currencyCode,
      pricesIncludeTax: next.usesInclusiveTax,
      receiptFields: receiptFieldsOf(plan),
      lines: next.items.map(({ quantity, unitPrice, taxRate }) => ({
        quantity,
        unitPrice,
        taxRate,
      })),
    });
    return view && !("code" in view)
      ? { view, form: identityOfFields(next) }
      : null;
  } catch {
    // The save checks again.
    return null;
  }
}

interface Options {
  fields: BillFields;
  setFields: Dispatch<SetStateAction<BillFields>>;
  touched: Touched;
  attemptId: string;
  baseCurrency: string;
  onError: (text: string | null) => void;
}

/** The toast or the form error for a file the server refused. */
function useRefusal(onError: (text: string | null) => void) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const router = useRouter();
  return function refused(code: string, documentId?: string) {
    if (code === "usedElsewhere" && documentId) {
      toast.error(t("duplicateReceiptTitle"), {
        action: {
          label: t("duplicateReceiptOpen"),
          onClick: () => router.push(`/expenses/${documentId}`),
        },
      });
    } else if (code === "forbidden") {
      toast.error(tCommon("noPermission"));
    } else {
      onError(t(`fileError.${code}` as "fileError.failed"));
    }
  };
}

/** Fills the form from a read receipt and keeps what it wrote apart from what was typed. */
function useReceiptFill({
  fields,
  setFields,
  touched,
  baseCurrency,
}: Pick<Options, "fields" | "setFields" | "touched" | "baseCurrency">) {
  const [prompt, setPrompt] = useState(false);
  const [printed, setPrinted] = useState<Printed | null>(null);
  const preview = usePreview(fields, setFields);
  const [origin, setOrigin] = useState(emptyReceiptOrigin);
  // The read takes seconds: the form is taken as it is when it ends, not as it
  // was when the file was picked.
  const latest = useRef({ fields, touched });
  useEffect(() => {
    latest.current = { fields, touched };
  });

  function fill(result: UploadedReceipt): BillFields | null {
    const { fields: cur, touched: set } = latest.current;
    const plan = planAutofill(result, cur, set, baseCurrency);
    if (!plan) return null;
    const next = { ...cur, ...plan.nextState };
    latest.current = { fields: next, touched: set };
    setFields(next);
    preview.show(plan);
    setOrigin((prev) => recordReceiptOrigin(prev, plan));
    const data = result.extractedData;
    if (data) {
      const added = next.items.filter((i) => plan.previewLineItems.has(i.id));
      setPrinted((prev) => ({
        totalAmount: data.totalAmount,
        vatAmount: data.vatAmount,
        currency: data.currency,
        linesRead: added.length > 0 || !!prev?.linesRead,
        unratedIds: new Set([
          ...(prev?.unratedIds ?? []),
          ...added.filter((i) => i.taxRate === "").map((i) => i.id),
        ]),
        refusedDismissed: !!prev?.refusedDismissed,
      }));
    }
    return next;
  }

  /** Fills the form from the receipt and asks, unless the user chose "always". */
  function fillAndAsk(result: UploadedReceipt) {
    const filled = fill(result);
    if (localStorage.getItem("receiptAutofillPreference") === "always") {
      preview.clear();
      setPrompt(false);
    } else {
      setPrompt(true);
    }
    return filled;
  }

  function discard() {
    const result = discardPreview({
      state: fields,
      previewFields: preview.previewFields,
      previewLineItems: preview.previewLines,
      snapshot: preview.snapshot,
      inclusiveTouched: touched.inclusive,
    });
    setFields((cur) => ({ ...cur, ...result.nextState }));
    preview.clear();
    setPrinted(null);
    setPrompt(false);
  }

  /** Fills the form; answers what was filled, only when it is what was checked. */
  function fillChecked(
    result: UploadedReceipt,
    checked: string | undefined,
  ): BillFields | null {
    const { fields: cur, touched: set } = latest.current;
    const plan = planAutofill(result, cur, set, baseCurrency);
    const unchanged =
      !!plan && identityOfFields({ ...cur, ...plan.nextState }) === checked;
    const filled = fillAndAsk(result);
    // A form that changed while the panel was open was not checked.
    return unchanged ? filled : null;
  }

  function apply() {
    preview.clear();
    setPrompt(false);
  }

  function applyAlways() {
    localStorage.setItem("receiptAutofillPreference", "always");
    apply();
  }

  function clear() {
    preview.clear();
    setOrigin(emptyReceiptOrigin());
    setPrinted(null);
    setPrompt(false);
  }

  return {
    preview,
    latest,
    fillAndAsk,
    fillChecked,
    discard,
    apply,
    applyAlways,
    clear,
    prompt,
    setPrompt,
    printed,
    setPrinted,
    origin,
    setOrigin,
  };
}

/** The receipt of a new expense: upload, reading, the preview of what was filled in, and removal. */
export function useBillReceipt({
  fields,
  setFields,
  touched,
  attemptId,
  baseCurrency,
  onError,
}: Options) {
  const t = useTranslations("expenses");
  const refused = useRefusal(onError);
  const [file, setFile] = useState<UploadedReceipt | null>(null);
  const [uploading, setUploading] = useState(false);
  const [noData, setNoData] = useState(false);
  const filling = useReceiptFill({
    fields,
    setFields,
    touched,
    baseCurrency,
  });
  const {
    preview,
    latest,
    fillAndAsk,
    fillChecked,
    discard,
    prompt,
    setPrompt,
    printed,
    setPrinted,
    origin,
    setOrigin,
  } = filling;
  // The receipt matches an expense the user has: shown before the form is filled.
  const [match, setMatch] = useState<{ view: MatchView; form: string } | null>(
    null,
  );

  async function upload(picked: File) {
    onError(null);
    // Refuse here too: a file the server will not take is not worth sending.
    if (picked.size > MAX_RECEIPT_BYTES) {
      onError(t("fileError.tooLarge"));
      return;
    }
    setUploading(true);
    const data = new FormData();
    data.set("file", picked);
    try {
      const result = await uploadReceipt(data);
      if (!result.ok) {
        refused(result.code, result.documentId);
        setUploading(false);
        return;
      }
      const hasData = readSomething(result.extractedData);
      // A match is found before the file is shown, so it cannot be removed
      // while the check runs.
      const { fields: now, touched: set } = latest.current;
      const found = hasData
        ? await matchOf(result, now, set, { attemptId, baseCurrency })
        : null;
      setFile(result);
      setPrompt(false);
      setNoData(false);
      setMatch(found);
      if (result.aiError) onError(t(result.aiError));
      if (hasData && !found) fillAndAsk(result);
      else if (!hasData && !result.aiError) setNoData(true);
    } catch {
      onError(t("fileError.failed"));
    }
    setUploading(false);
  }

  /** The file and what it filled in that the person did not change go. */
  function remove() {
    setFields((cur) => ({
      ...cur,
      ...removeReceiptValues({
        state: cur,
        origin,
        inclusiveTouched: touched.inclusive,
      }),
    }));
    reset();
    onError(null);
  }

  function reset() {
    filling.clear();
    setMatch(null);
    setFile(null);
    setNoData(false);
  }

  return {
    file,
    uploading,
    prompt,
    noData,
    printed,
    previewFields: preview.previewFields,
    previewLines: preview.previewLines,
    release: preview.release,
    releaseLine: preview.releaseLine,
    releaseSupplier: preview.releaseSupplier,
    match,
    upload,
    remove,
    reset,
    discard,
    apply: filling.apply,
    applyAlways: filling.applyAlways,
    closeNoData: () => setNoData(false),
    /** A saved contact was found by the tax ID the receipt gave. */
    vatMatched: (input: Parameters<typeof recordVatMatch>[1]) =>
      setOrigin((prev) => recordVatMatch(prev, input)),
    dismissRefused: () =>
      setPrinted((prev) => prev && { ...prev, refusedDismissed: true }),
    /** "Use it as a new expense": the form is filled; answers what was filled, when unchanged. */
    useAsNew(): BillFields | null {
      if (!file) return null;
      const checked = match?.form;
      setMatch(null);
      return fillChecked(file, checked);
    },
  };
}

export type BillReceipt = ReturnType<typeof useBillReceipt>;
