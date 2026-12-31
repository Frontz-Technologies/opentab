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
import {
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
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { uploadReceipt, type UploadedReceipt } from "../bill-receipt-actions";
import type { MatchView } from "../match-view";
import { identityOfFields, type BillFields } from "./form-values";
import {
  matchOf,
  planAutofill,
  readSomething,
  type Plan,
  type Printed,
  type Touched,
} from "./receipt-plan";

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

interface Options {
  fields: BillFields;
  setFields: Dispatch<SetStateAction<BillFields>>;
  touched: Touched;
  attemptId: string;
  baseCurrency: string;
  onError: (text: string | null) => void;
  /** The supplier credit form: its upload takes a credit note. */
  forCredit?: boolean;
}

/** The toast or the form error for a file the server refused. */
function useRefusal(onError: (text: string | null) => void) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const router = useRouter();
  return function refused(code: string, documentId?: string, inboxId?: string) {
    if ((code === "waitsInInbox" || code === "creditNote") && inboxId) {
      toast.error(t(`fileError.${code}`), {
        action: {
          label: t("inbox.openForm"),
          onClick: () => router.push(`/expenses/new?inbox=${inboxId}`),
        },
      });
    } else if (code === "creditNote") {
      // Read as one, not waiting in the inbox: the words stay on the form.
      onError(t("fileError.creditNote"));
      toast.error(t("fileError.creditNote"), {
        action: {
          label: t("creditForm.title"),
          onClick: () => router.push("/expenses/new?credit"),
        },
      });
    } else if (code === "usedElsewhere" && documentId) {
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

/** A supplier credit never fills the bill form: there it is a refusal. */
const forForm = (
  result: Awaited<ReturnType<typeof uploadReceipt>>,
  forCredit = false,
): typeof result =>
  result.ok && result.creditNote && !forCredit
    ? { ok: false, code: "creditNote" }
    : result;

/** The receipt of a new expense: upload, reading, the preview of what was filled in, and removal. */
export function useBillReceipt({
  fields,
  setFields,
  touched,
  attemptId,
  baseCurrency,
  onError,
  forCredit,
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
    if (forCredit) data.set("for", "supplier_credit");
    try {
      const result = forForm(await uploadReceipt(data), forCredit);
      if (!result.ok) {
        refused(result.code, result.documentId, result.inboxId);
        setUploading(false);
        return;
      }
      const hasData = readSomething(result.extractedData);
      // A match is found before the file is shown, so it cannot be removed
      // while the check runs.
      const { fields: now, touched: set } = latest.current;
      const found =
        hasData && !forCredit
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
