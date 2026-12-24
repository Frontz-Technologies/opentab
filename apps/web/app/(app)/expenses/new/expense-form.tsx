"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { isForbidden } from "@/components/forms/is-forbidden";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Hourglass, Upload, Paperclip, X, Info, Sparkles } from "lucide-react";
import type { ExpenseCategory, ExpenseGroup } from "@opentab/db/schema";
import type { ContactWithVat as Contact } from "@/lib/contacts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { DatePicker } from "@/components/ui/date-picker";
import { CategoryCombobox } from "./category-combobox";
import { ExpenseMatchPanel } from "./expense-match-panel";
import type { MatchView } from "../match-view";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  LineItemsBuilder,
  useFocusFirstInvalid,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { decidePriceBasis } from "@/lib/expenses/price-basis";
import { receiptNoticeOf } from "@/lib/expenses/receipt-notice";
import { ReceiptNoticeBox } from "@/components/expenses/receipt-notice";
import { buildAutofilledLineItems } from "@/lib/expenses/autofill-line-items";
import type { ExpenseSeed } from "@/lib/expenses/seed-from-source";
import { GROUP_TYPE_MARKER } from "@/lib/expenses/group-type";
import { lineFormErrors } from "@/lib/entities/document-amounts";
import {
  acceptExtractionPreview,
  discardPreview,
  exitFieldPreview,
  exitItemPreview,
  emptyReceiptOrigin,
  recordReceiptOrigin,
  recordVatMatch,
  releaseSupplierPreview,
  removeReceiptValues,
  type PreviewableFieldName,
  type Snapshot,
} from "@/lib/expenses/extraction-preview-state";
import {
  createExpense,
  addReceiptToExpense,
  checkReceiptMatch,
  uploadAndExtractReceipt,
  cleanupTempAttachment,
  lookupVat,
  findContactByVat,
  createSupplierContact,
  type ReceiptExtractedData,
  type UploadedFileInfo,
  type UploadReceiptResult,
} from "../actions";
import { isCountrySupportedByAnySource } from "@/lib/business-lookup/registry";
import { detectCountryFromTaxId } from "@/lib/utils";
import { SupplierCombobox } from "@/components/expenses/supplier-combobox";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import { ContactQuickCreateDialog } from "@/components/expenses/contact-quick-create-dialog";

type UploadReceiptSuccess = Extract<UploadReceiptResult, { success: true }>;

type FieldErrors = Record<string, string[] | undefined>;

const KNOWN_ERROR_KEYS = [
  "categoryRequired",
  "attachmentInvalid",
  "ai_budget_exceeded",
  "ai_config",
  "ai_demo_unavailable",
] as const;
type KnownErrorKey = (typeof KNOWN_ERROR_KEYS)[number] | "match.busy";

/** Codes of a refused receipt file: the same texts as on a saved expense. */
const FILE_ERROR_CODES = [
  "notFound",
  "failed",
  "tooMany",
  "alreadyAttached",
  "empty",
  "tooLarge",
  "type",
  "usedElsewhere",
  "demoStorage",
] as const;
type FileErrorCode = (typeof FILE_ERROR_CODES)[number];
const isFileError = (code: unknown): code is FileErrorCode =>
  (FILE_ERROR_CODES as readonly unknown[]).includes(code);

function formatExpenseError(
  error: FieldErrors | string | undefined,
  t: (key: KnownErrorKey | `fileError.${FileErrorCode}`) => string,
): string {
  if (typeof error === "string") {
    if (isFileError(error)) return t(`fileError.${error}`);
    if ((KNOWN_ERROR_KEYS as readonly string[]).includes(error)) {
      return t(error as KnownErrorKey);
    }
    return error;
  }
  if (error) {
    for (const messages of Object.values(error)) {
      const first = messages?.[0];
      if (isFileError(first)) return t(`fileError.${first}`);
      if (first === "busy") return t("match.busy");
      if (first && (KNOWN_ERROR_KEYS as readonly string[]).includes(first)) {
        return t(first as KnownErrorKey);
      }
    }
  }
  return JSON.stringify(error);
}

/** What identifies the document: an edit of any of these is a different document. */
const formIdentity = (s: {
  contactId: string;
  supplierName: string;
  supplierVat: string;
  supplierInvoiceNumber: string;
  expenseDate: string;
  currencyCode: string;
  usesInclusiveTax: boolean;
  items: LineItem[];
}) =>
  JSON.stringify([
    s.contactId,
    s.supplierName,
    s.supplierVat,
    s.supplierInvoiceNumber,
    s.expenseDate,
    s.currencyCode,
    s.usesInclusiveTax,
    s.items,
  ]);

/** The form without line ids, which a new fill makes afresh: for comparing two fills. */
const formContent = (s: Parameters<typeof formIdentity>[0]) =>
  formIdentity({
    ...s,
    items: s.items.map(({ name, quantity, unitPrice, taxRate }) => ({
      name,
      quantity,
      unitPrice,
      taxRate,
    })) as LineItem[],
  });

/**
 * Whether a form is still the one the user chose to save as a new expense: the
 * same, or the same with lines whose rate was blank then and is filled now.
 * Only with prices that include VAT, where a rate does not change the total;
 * before VAT the total is known only with the rate, so it is checked again.
 */
const isChosenForm = (
  chosen: Parameters<typeof formIdentity>[0],
  now: Parameters<typeof formIdentity>[0],
) => {
  const blanked =
    chosen.usesInclusiveTax && now.items.length === chosen.items.length
      ? now.items.map((item, i) =>
          chosen.items[i].taxRate.trim() === ""
            ? { ...item, taxRate: "" }
            : item,
        )
      : now.items;
  return formContent(chosen) === formContent({ ...now, items: blanked });
};

interface ExpenseFormProps {
  contacts: Contact[];
  groups: ExpenseGroup[];
  categories: ExpenseCategory[];
  defaultCurrency: string;
  defaultTaxRate: string;
  aiExtractionAvailable?: boolean;
  seed?: ExpenseSeed | null;
  orgCountryCode?: string | null;
}

export function ExpenseForm({
  contacts,
  groups,
  categories,
  defaultCurrency,
  defaultTaxRate,
  aiExtractionAvailable = false,
  seed = null,
  orgCountryCode,
}: ExpenseFormProps) {
  const t = useTranslations("expenses");
  const tContacts = useTranslations("contacts");
  const tLine = useTranslations("lineItems");
  const locale = useLocale();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [contactId, setContactId] = useState(seed?.contactId ?? "");
  const [supplierName, setSupplierName] = useState(seed?.contactName ?? "");
  const [supplierVat, setSupplierVat] = useState("");
  const [supplierLookupPending, setSupplierLookupPending] = useState(false);
  const [vatMatchToast, setVatMatchToast] = useState<string | null>(null);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [vatMatchChecked, setVatMatchChecked] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState(seed?.categoryId ?? "");
  // expenseDate intentionally NOT seeded — always defaults to today.
  const [expenseDate, setExpenseDate] = useState(
    new Date().toISOString().split("T")[0],
  );
  // Date and currency start with a value, so only a change by the user
  // marks them as typed; a receipt read leaves those alone.
  const [dateTouched, setDateTouched] = useState(false);
  const [currencyTouched, setCurrencyTouched] = useState(false);
  // The switch has a value from the start too: only the user's click counts.
  const [inclusiveTouched, setInclusiveTouched] = useState(false);
  const [paymentDate, setPaymentDate] = useState("");
  const [currencyCode, setCurrencyCode] = useState(
    seed?.currencyCode ?? defaultCurrency,
  );
  const [usesInclusiveTax, setUsesInclusiveTax] = useState(
    seed?.usesInclusiveTax ?? false,
  );
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState("");
  const [description, setDescription] = useState(seed?.description ?? "");
  const [notes, setNotes] = useState(seed?.notes ?? "");
  const [items, setItems] = useState<LineItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  // One id per form: a repeated submit of it is one expense on the server.
  const [attemptId, setAttemptId] = useState(() => crypto.randomUUID());
  // The send whose answer was lost: only an unchanged resend may reuse its id.
  const lostSend = useRef<string | null>(null);
  // Documents the typed expense matches, plus the form they were found for: an
  // edit of what identifies the document hides them, and the next Save checks
  // again.
  const [found, setFound] = useState<{ view: MatchView; form: string } | null>(
    null,
  );
  // Receipt just read matches a document the user has, shown before the form is
  // filled in. `form` is the form checked: "Use it as a new expense" skips the
  // next check only for that form.
  const [uploadMatch, setUploadMatch] = useState<{
    view: MatchView;
    form: string;
  } | null>(null);
  // Why "Add my file to it" was refused, shown in the panel.
  const [addError, setAddError] = useState<string | null>(null);
  // The form for which the user said "use it as a new expense": a Save of it
  // is not checked again. Any edit of the form drops it, except filling a rate that was blank then
  // (see isChosenForm).
  const [separateFor, setSeparateFor] = useState<
    Parameters<typeof formIdentity>[0] | null
  >(null);
  const [uploadedFile, setUploadedFile] = useState<UploadedFileInfo | null>(
    null,
  );
  const [extractResult, setExtractResult] =
    useState<UploadReceiptSuccess | null>(null);
  const [showAutofillPrompt, setShowAutofillPrompt] = useState(false);
  const [showNoDataNotice, setShowNoDataNotice] = useState(false);
  const [previewFields, setPreviewFields] = useState<Set<PreviewableFieldName>>(
    new Set(),
  );
  const [previewLineItems, setPreviewLineItems] = useState<Set<string>>(
    new Set(),
  );
  const [preExtractionSnapshot, setPreExtractionSnapshot] = useState<Snapshot>(
    {},
  );
  // Values that came from the attached receipt and that the user has not
  // changed since. Outlives Apply, so removing the file can undo them.
  const [receiptOrigin, setReceiptOrigin] = useState(emptyReceiptOrigin);
  // The amounts the read document printed, while lines of that read are in the
  // form: what the notice compares the form with.
  const [receiptPrinted, setReceiptPrinted] = useState<{
    totalAmount: string | null;
    vatAmount: string | null;
    currency: string | null;
    /** This read put lines in the form. */
    linesRead: boolean;
    /** The lines of this read whose rate the document did not show. */
    unratedIds: Set<string>;
    /** The user closed the "not taken over" text. */
    refusedDismissed: boolean;
  } | null>(null);
  // Wrong lines are named, and focused, once the user has tried to save.
  const [attempts, setAttempts] = useState(0);
  const lineErrors = lineFormErrors({ items, usesInclusiveTax });
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);
  const [isUploading, setIsUploading] = useState(false);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tCommon = useTranslations("common");
  /** A refusal is a toast like on every other form; true when it was one. */
  const refused = (error: unknown) => {
    if (!isForbidden({ error })) return false;
    toast.error(tCommon("noPermission"));
    return true;
  };

  const selectedContact = contacts.find((c) => c.id === contactId);

  /** The supplier name and tax ID a saved contact gives, else what was typed: what Save sends. */
  function contactFieldsOf(id: string, name: string, vat: string) {
    const contact = contacts.find((c) => c.id === id);
    return {
      contactName: contact?.displayName ?? name ?? "",
      contactVatNumber: contact?.vatNumber ?? vat ?? "",
    };
  }

  // The read takes seconds; applyAutofill runs after it from the render in
  // which the file was picked. Read the form as it is now, not as it was.
  const latestForm = useRef({
    contactId,
    supplierName,
    supplierVat,
    supplierInvoiceNumber,
    expenseDate,
    currencyCode,
    description,
    categoryId,
    items,
    usesInclusiveTax,
    dateTouched,
    currencyTouched,
    inclusiveTouched,
  });
  useEffect(() => {
    latestForm.current = {
      contactId,
      supplierName,
      supplierVat,
      supplierInvoiceNumber,
      expenseDate,
      currencyCode,
      description,
      categoryId,
      items,
      usesInclusiveTax,
      dateTouched,
      currencyTouched,
      inclusiveTouched,
    };
  });

  // Auto-promote to a matching contact when the VAT field exactly matches a
  // saved one. Runs for typed VAT and for AI extraction or Business Lookup
  // values set via `setSupplierVat`. Debounced to avoid hammering the action.
  useEffect(() => {
    const trimmed = supplierVat.trim().replace(/\s/g, "").toUpperCase();
    if (!trimmed) return;
    if (contactId) return;
    if (vatMatchChecked === trimmed) return;
    let cancelled = false;
    const handle = setTimeout(async () => {
      const match = await findContactByVat(trimmed);
      // Drop the result if a newer effect run fired: a fast typist or an
      // AI-extraction setter race would otherwise let a stale match overwrite
      // fresh form state.
      if (cancelled) return;
      setVatMatchChecked(trimmed);
      if (match) {
        const before = latestForm.current;
        setReceiptOrigin((o) =>
          recordVatMatch(o, {
            before: {
              supplierName: before.supplierName,
              supplierVat: before.supplierVat,
            },
            match: {
              contactId: match.id,
              supplierName: match.displayName ?? "",
              supplierVat: match.vatNumber ?? "",
            },
          }),
        );
        setContactId(match.id);
        setSupplierName(match.displayName ?? "");
        setSupplierVat(match.vatNumber ?? "");
        if (match.defaultCurrency) setCurrencyCode(match.defaultCurrency);
        setVatMatchToast(match.displayName ?? "");
        setTimeout(() => setVatMatchToast(null), 4000);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [supplierVat, contactId, vatMatchChecked]);

  // Track whether the form has unsaved data
  const isDirty =
    !!uploadedFile ||
    !!contactId ||
    !!supplierName ||
    !!categoryId ||
    !!description ||
    !!notes ||
    !!supplierInvoiceNumber ||
    items.length > 0;

  const submittedRef = useRef(false);

  const identity = formIdentity({
    contactId,
    supplierName,
    supplierVat,
    supplierInvoiceNumber,
    expenseDate,
    currencyCode,
    usesInclusiveTax,
    items,
  });
  const match = found?.form === identity ? found.view : null;

  // Hidden once the user changes the currency: the printed amounts are in
  // the document's own.
  const notice =
    receiptPrinted &&
    (!receiptPrinted.currency ||
      receiptPrinted.currency.toUpperCase() === currencyCode.toUpperCase())
      ? receiptNoticeOf({
          items,
          usesInclusiveTax,
          totalAmount: receiptPrinted.totalAmount,
          vatAmount: receiptPrinted.vatAmount,
          linesRead: receiptPrinted.linesRead,
          refusedDismissed: receiptPrinted.refusedDismissed,
        })
      : null;

  const [rateInfo, setRateInfo] = useState<{
    rate: number;
    effectiveDate: string;
    staleFallback: boolean;
  } | null>(null);

  useEffect(() => {
    if (currencyCode === defaultCurrency || !expenseDate) {
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(
          `/api/fx/preview?date=${encodeURIComponent(expenseDate)}&from=${encodeURIComponent(currencyCode)}&to=${encodeURIComponent(defaultCurrency)}`,
          { signal: ctrl.signal },
        );
        if (r.ok) setRateInfo(await r.json());
        else setRateInfo(null);
      } catch {
        setRateInfo(null);
      }
    }, 300);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [currencyCode, expenseDate, defaultCurrency]);

  /** The form as filling in the receipt would leave it; nothing is changed. */
  function planAutofill(result: UploadReceiptSuccess) {
    const data = result.extractedData;
    if (!data) return null;
    const cur = latestForm.current;

    // The read decides the switch only while it fills the lines and the user
    // has not set it; "unclear" leaves it as it is.
    const fills =
      cur.items.length === 0 && (data.lineItems.length > 0 || data.totalAmount);
    const basis =
      fills && !cur.inclusiveTouched
        ? decidePriceBasis({
            lines: data.lineItems,
            totalAmount: data.totalAmount,
            netAmount: data.netAmount,
            vatAmount: data.vatAmount,
          })
        : "unclear";
    const inclusive =
      basis === "unclear" ? cur.usesInclusiveTax : basis === "inclusive";
    const builtItems = fills
      ? buildAutofilledLineItems({
          lineItems: data.lineItems,
          totalAmount: data.totalAmount,
          description: data.description,
          usesInclusiveTax: inclusive,
        })
      : [];

    return acceptExtractionPreview({
      state: {
        contactId: cur.contactId,
        supplierName: cur.supplierName,
        supplierVat: cur.supplierVat,
        supplierInvoiceNumber: cur.supplierInvoiceNumber,
        expenseDate: cur.expenseDate,
        currencyCode: cur.currencyCode,
        description: cur.description,
        categoryId: cur.categoryId,
        items: cur.items,
        usesInclusiveTax: cur.usesInclusiveTax,
      },
      defaultCurrency,
      usesInclusiveTax: inclusive,
      supplierMatch: result.supplierMatch ?? null,
      data,
      builtItems,
      userSet: { date: cur.dateTouched, currency: cur.currencyTouched },
    });
  }

  function applyAutofill(result: UploadReceiptSuccess) {
    const accepted = planAutofill(result);
    if (!accepted) return null;
    setContactId(accepted.nextState.contactId);
    setSupplierName(accepted.nextState.supplierName);
    setSupplierVat(accepted.nextState.supplierVat);
    setSupplierInvoiceNumber(accepted.nextState.supplierInvoiceNumber);
    setExpenseDate(accepted.nextState.expenseDate);
    setCurrencyCode(accepted.nextState.currencyCode);
    setDescription(accepted.nextState.description);
    setCategoryId(accepted.nextState.categoryId);
    setItems(accepted.nextState.items);
    setUsesInclusiveTax(accepted.nextState.usesInclusiveTax);

    setPreviewFields(accepted.previewFields);
    setPreviewLineItems(accepted.previewLineItems);
    setPreExtractionSnapshot(accepted.snapshot);
    setReceiptOrigin((prev) => recordReceiptOrigin(prev, accepted));
    // Every fill records what the document printed. A second fill of the same
    // read adds no lines: it keeps what the first one found.
    const data = result.extractedData;
    if (data) {
      const { totalAmount, vatAmount, currency } = data;
      const added = accepted.nextState.items.filter((i) =>
        accepted.previewLineItems.has(i.id),
      );
      setReceiptPrinted((prev) => ({
        totalAmount,
        vatAmount,
        currency,
        linesRead: added.length > 0 || !!prev?.linesRead,
        unratedIds: new Set([
          ...(prev?.unratedIds ?? []),
          ...added.filter((i) => i.taxRate === "").map((i) => i.id),
        ]),
        refusedDismissed: !!prev?.refusedDismissed,
      }));
    }
    return accepted.nextState;
  }

  /** Fills the form from the receipt and asks, unless the user chose "always". */
  function fillFromReceipt(result: UploadReceiptSuccess) {
    const filled = applyAutofill(result);
    if (localStorage.getItem("receiptAutofillPreference") === "always") {
      handleApplyPanel();
    } else {
      setShowAutofillPrompt(true);
    }
    return filled;
  }

  /** The differences whose value the receipt gave, not the user. */
  function receiptFieldsOf(
    accepted: NonNullable<ReturnType<typeof planAutofill>>,
  ) {
    const filled = accepted.previewFields;
    const lines = accepted.previewLineItems.size > 0;
    return [
      filled.has("supplierInvoiceNumber") && "number",
      filled.has("expenseDate") && "date",
      filled.has("currencyCode") && "currency",
      (filled.has("supplierName") ||
        filled.has("supplierVat") ||
        filled.has("contactId")) &&
        "party",
      lines && "amount",
      lines && "vat",
    ].filter((f): f is NonNullable<typeof f> & string => !!f) as (
      "number" | "date" | "currency" | "party" | "amount" | "vat"
    )[];
  }

  /**
   * Panel for a document the form would match once the receipt is filled in, or
   * null (also when the check fails: the save checks again). It sends the form
   * as Save would.
   */
  async function receiptMatch(accepted: ReturnType<typeof planAutofill>) {
    if (!accepted) return null;
    const next = accepted.nextState;
    try {
      const checked = await checkReceiptMatch({
        contactId: next.contactId || null,
        ...contactFieldsOf(next.contactId, next.supplierName, next.supplierVat),
        supplierInvoiceNumber: next.supplierInvoiceNumber,
        expenseDate: next.expenseDate || null,
        currencyCode: next.currencyCode,
        usesInclusiveTax: next.usesInclusiveTax,
        receiptFields: receiptFieldsOf(accepted),
        items: next.items.map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          taxRate: i.taxRate,
        })),
      });
      if (!checked.success || !checked.match) return null;
      return {
        view: checked.match,
        form: formContent(next),
      };
    } catch {
      return null;
    }
  }

  function handleApplyPanel() {
    setPreviewFields(new Set());
    setPreviewLineItems(new Set());
    setPreExtractionSnapshot({});
    setShowAutofillPrompt(false);
  }

  function handleDiscardPanel() {
    const result = discardPreview({
      state: {
        contactId,
        supplierName,
        supplierVat,
        supplierInvoiceNumber,
        expenseDate,
        currencyCode,
        description,
        categoryId,
        items,
        usesInclusiveTax,
      },
      previewFields,
      previewLineItems,
      snapshot: preExtractionSnapshot,
      inclusiveTouched,
    });
    setContactId(result.nextState.contactId);
    setSupplierName(result.nextState.supplierName);
    setSupplierVat(result.nextState.supplierVat);
    setSupplierInvoiceNumber(result.nextState.supplierInvoiceNumber);
    setExpenseDate(result.nextState.expenseDate);
    setCurrencyCode(result.nextState.currencyCode);
    setDescription(result.nextState.description);
    setCategoryId(result.nextState.categoryId);
    setItems(result.nextState.items);
    setUsesInclusiveTax(result.nextState.usesInclusiveTax);
    setPreviewFields(new Set());
    setPreviewLineItems(new Set());
    setPreExtractionSnapshot({});
    setReceiptPrinted(null);
    setShowAutofillPrompt(false);
  }

  // Supplier name, VAT and contact are one unit: once the user gives one a
  // value, the receipt's other two leave the preview and revert. `null`: a
  // contact was picked or cleared, so all three leave the preview.
  function handleSupplierEdit(edited: "supplierName" | "supplierVat" | null) {
    const result = releaseSupplierPreview({
      state: {
        contactId,
        supplierName,
        supplierVat,
        supplierInvoiceNumber,
        expenseDate,
        currencyCode,
        description,
        categoryId,
        items,
        usesInclusiveTax,
      },
      edited,
      previewFields,
      snapshot: preExtractionSnapshot,
    });
    setContactId(result.nextState.contactId);
    setSupplierName(result.nextState.supplierName);
    setSupplierVat(result.nextState.supplierVat);
    setPreviewFields(result.previewFields);
    setPreExtractionSnapshot(result.snapshot);
  }

  function handleExitFieldPreview(name: PreviewableFieldName) {
    if (!previewFields.has(name)) return;
    const result = exitFieldPreview({
      name,
      previewFields,
      snapshot: preExtractionSnapshot,
    });
    setPreviewFields(result.previewFields);
    setPreExtractionSnapshot(result.snapshot);
  }

  function handleExitItemPreview(id: string) {
    if (!previewLineItems.has(id)) return;
    const result = exitItemPreview({ id, previewLineItems });
    setPreviewLineItems(result.previewLineItems);
  }

  const previewWrapperClass =
    "rounded-lg bg-primary/10 outline outline-1 outline-primary/15 outline-offset-0 transition-colors duration-200";

  function fieldWrapperClass(name: PreviewableFieldName): string {
    return previewFields.has(name) ? previewWrapperClass : "";
  }

  async function handleReceiptUpload(file: File) {
    setError(null);
    // Refuse here too: a file the server will not take is not worth sending.
    if (file.size > MAX_RECEIPT_BYTES) {
      setError(t("fileError.tooLarge"));
      return;
    }
    setIsUploading(true);
    const formData = new FormData();
    formData.set("file", file);
    try {
      const result = await uploadAndExtractReceipt(formData);
      if (!result.success) {
        if ("duplicateExpenseId" in result) {
          const duplicateId = result.duplicateExpenseId;
          toast.error(t("duplicateReceiptTitle"), {
            action: {
              label: t("duplicateReceiptOpen"),
              onClick: () => router.push(`/expenses/${duplicateId}`),
            },
          });
          setIsUploading(false);
          return;
        }
        if (!refused(result.error)) {
          setError(formatExpenseError(result.error ?? "Upload failed", t));
        }
        setIsUploading(false);
        return;
      }
      const data = result.extractedData;
      const hasData =
        data &&
        (data.vendorName ||
          data.totalAmount ||
          data.date ||
          data.categoryId ||
          data.lineItems.length > 0);
      // A match is found before the file is shown, so it cannot be removed
      // while the check runs.
      const found = hasData ? await receiptMatch(planAutofill(result)) : null;
      setUploadedFile(result.fileInfo ?? null);
      setExtractResult(result);
      setShowAutofillPrompt(false);
      setShowNoDataNotice(false);
      if (result.aiError) setError(formatExpenseError(result.aiError, t));
      setUploadMatch(found);
      setSeparateFor(null);
      setAddError(null);

      if (hasData && !found) {
        fillFromReceipt(result);
      } else if (!hasData && !result.aiError) {
        setShowNoDataNotice(true);
      }
    } catch {
      setError(t("fileError.failed"));
    }
    setIsUploading(false);
  }

  async function handleRemoveAttachment() {
    if (uploadedFile) {
      // Values from this receipt that the user did not change go with it.
      const next = removeReceiptValues({
        state: {
          contactId,
          supplierName,
          supplierVat,
          supplierInvoiceNumber,
          expenseDate,
          currencyCode,
          description,
          categoryId,
          items,
          usesInclusiveTax,
        },
        origin: receiptOrigin,
        inclusiveTouched,
      });
      setContactId(next.contactId);
      setSupplierName(next.supplierName);
      setSupplierVat(next.supplierVat);
      setSupplierInvoiceNumber(next.supplierInvoiceNumber);
      setExpenseDate(next.expenseDate);
      setCurrencyCode(next.currencyCode);
      setDescription(next.description);
      setCategoryId(next.categoryId);
      setItems(next.items);
      setUsesInclusiveTax(next.usesInclusiveTax);
      setPreviewFields(new Set());
      setPreviewLineItems(new Set());
      setPreExtractionSnapshot({});
      setReceiptOrigin(emptyReceiptOrigin());
      setReceiptPrinted(null);
      await cleanupTempAttachment(uploadedFile.filePath);
      setUploadMatch(null);
      setUploadedFile(null);
      setExtractResult(null);
      setShowAutofillPrompt(false);
      setShowNoDataNotice(false);
      setError(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  // Group names are stored per-locale on expense_group (nameEn notNull,
  // nameEl/nameEs/nameDe nullable). Use the active locale's field, fall back to
  // nameEn.
  function groupNameForLocale(g: ExpenseGroup): string {
    if (locale === "el" && g.nameEl) return g.nameEl;
    if (locale === "es" && g.nameEs) return g.nameEs;
    if (locale === "de" && g.nameDe) return g.nameDe;
    return g.nameEn;
  }

  // Default the first line item's name from the selected category when the user
  // typed nothing custom. Only touches the FIRST item; multi-line expenses are
  // unaffected. Kept in the onChange path, not useEffect.
  function handleCategoryChange(newCategoryId: string) {
    setCategoryId(newCategoryId);
    if (!newCategoryId) return;
    const cat = categories.find((c) => c.id === newCategoryId);
    if (!cat) return;
    setItems((prev) => {
      if (prev.length === 0) return prev;
      const [first, ...rest] = prev;
      if (first.name.trim()) return prev;
      return [{ ...first, name: cat.name }, ...rest];
    });
  }

  async function handleSupplierLookup() {
    const trimmed = supplierVat.trim();
    if (!trimmed) return;
    setSupplierLookupPending(true);
    try {
      const result = await lookupVat(trimmed);
      const name = result.ok ? result.data.company.name : "";
      if (name) {
        setSupplierName(name);
        toast.success(tContacts("vatLookupSuccess"));
      } else {
        toast.error(tContacts("vatLookupError"));
      }
    } catch {
      toast.error(tContacts("vatLookupError"));
    }
    setSupplierLookupPending(false);
  }

  async function handleClearAll() {
    if (uploadedFile) {
      await cleanupTempAttachment(uploadedFile.filePath);
    }
    setContactId("");
    setSupplierName("");
    setSupplierVat("");
    setCategoryId("");
    setExpenseDate(new Date().toISOString().split("T")[0]);
    setDateTouched(false);
    setPaymentDate("");
    setCurrencyCode(defaultCurrency);
    setCurrencyTouched(false);
    setUsesInclusiveTax(false);
    setInclusiveTouched(false);
    setSupplierInvoiceNumber("");
    setDescription("");
    setNotes("");
    setItems([]);
    setPreviewFields(new Set());
    setPreviewLineItems(new Set());
    setPreExtractionSnapshot({});
    setReceiptOrigin(emptyReceiptOrigin());
    setReceiptPrinted(null);
    setAttempts(0);
    setError(null);
    setUploadMatch(null);
    setAddError(null);
    setSeparateFor(null);
    setUploadedFile(null);
    setExtractResult(null);
    setShowAutofillPrompt(false);
    setShowNoDataNotice(false);
    setClearDialogOpen(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleSubmit(separate = false) {
    if (isUploading) return;
    setAddError(null);
    if (!categoryId) {
      setError(t("categoryRequired"));
      return;
    }
    if (items.length === 0) {
      setError(t("itemRequired"));
      return;
    }
    setAttempts((n) => n + 1);
    if (!expenseDate || lineErrors) {
      setError(tLine("fixHighlighted"));
      return;
    }

    const formData = new FormData();
    formData.set("contactId", contactId);
    formData.set("categoryId", categoryId);
    formData.set("expenseDate", expenseDate);
    formData.set("paymentDate", paymentDate);
    formData.set("currencyCode", currencyCode);
    formData.set("usesInclusiveTax", String(usesInclusiveTax));
    formData.set("supplierInvoiceNumber", supplierInvoiceNumber);
    const contactFields = contactFieldsOf(contactId, supplierName, supplierVat);
    formData.set("contactName", contactFields.contactName);
    formData.set("contactVatNumber", contactFields.contactVatNumber);
    formData.set("description", description);
    formData.set("notes", notes);
    formData.set("items", JSON.stringify(items));
    if (uploadedFile) {
      formData.set("attachment", JSON.stringify(uploadedFile));
    }
    const entry = JSON.stringify([...formData.entries()]);
    let sendId = attemptId;
    if (lostSend.current !== null && lostSend.current !== entry) {
      sendId = crypto.randomUUID();
      setAttemptId(sendId);
    }
    lostSend.current = null;
    formData.set("attemptId", sendId);
    if (
      separate ||
      (separateFor &&
        isChosenForm(separateFor, {
          contactId,
          supplierName,
          supplierVat,
          supplierInvoiceNumber,
          expenseDate,
          currencyCode,
          usesInclusiveTax,
          items,
        }))
    )
      formData.set("separate", "1");

    startTransition(async () => {
      try {
        const result = await createExpense(formData);
        if (result.success) {
          submittedRef.current = true;
          if ("replayed" in result && result.expense) {
            toast.message(t("match.alreadySaved"));
            router.push(`/expenses/${result.expense.id}`);
            return;
          }
          if ("fileNotAttached" in result) {
            toast.warning(t("fileNotAttached"));
          }
          router.push("/expenses");
        } else if ("match" in result && result.match) {
          setError(null);
          setFound({ view: result.match, form: identity });
        } else {
          if (!refused(result.error)) {
            setError(formatExpenseError(result.error, t));
          }
        }
      } catch (err) {
        if (err instanceof Error && /no rate available/i.test(err.message)) {
          toast.error(tCommon("rateUnavailable", { currency: currencyCode }));
          return;
        }
        // A server error carries a digest: let the error page report it.
        // Anything else (dropped connection, gateway page) is a lost answer.
        if ((err as { digest?: unknown } | null)?.digest) throw err;
        // The answer may have been lost after the server saved: keep the form
        // and the attempt id, so Save again is a replay and not a second expense.
        lostSend.current = entry;
        setError(t("match.unreachable"));
      }
    });
  }

  /** "Use it as a new expense": the form is filled and its Save is not checked again. */
  function handleUseAsNew() {
    if (!extractResult) return;
    const plan = planAutofill(extractResult);
    const unchanged =
      !!plan && formContent(plan.nextState) === uploadMatch?.form;
    setUploadMatch(null);
    const filled = fillFromReceipt(extractResult);
    // A form that changed while the panel was open was not checked.
    setSeparateFor(unchanged ? filled : null);
  }

  /** "Open it" on a receipt just read: the uploaded file is not needed. */
  async function handleOpenFromUpload(item: MatchView["items"][number]) {
    // The temp sweep removes the file later if this fails.
    try {
      if (uploadedFile) await cleanupTempAttachment(uploadedFile.filePath);
    } catch {
      // The sweep removes it.
    }
    submittedRef.current = true;
    router.push(item.type === "expense" ? `/expenses/${item.id}` : "/inbox");
  }

  /** "Add my file to it": the uploaded file goes to the expense the panel named. */
  function handleAddFile(expenseId: string) {
    if (!uploadedFile) return;
    setAddError(null);
    startTransition(async () => {
      try {
        const result = await addReceiptToExpense(
          expenseId,
          JSON.stringify(uploadedFile),
        );
        if (result.success) {
          submittedRef.current = true;
          router.push(`/expenses/${expenseId}`);
        } else {
          if (!refused(result.error)) {
            setAddError(formatExpenseError(result.error, t));
          }
        }
      } catch (err) {
        // A server error carries a digest; anything else is a lost answer.
        // Clicking again is safe: the same file on the same expense is "already".
        if ((err as { digest?: unknown } | null)?.digest) throw err;
        setAddError(t("match.unreachableAdd"));
      }
    });
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      <UnsavedChangesGuard isDirty={isDirty} />
      <div className="bg-surface-container rounded-xl p-6">
        {!uploadedFile ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Empty the input so choosing the same file after a failed
                // read fires a change again.
                e.target.value = "";
                if (file) handleReceiptUpload(file);
              }}
            />
            <Button
              variant="outline"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || isPending}
            >
              {isUploading ? (
                <Hourglass className="h-[18px] w-[18px] mr-1" />
              ) : (
                <Upload className="h-[18px] w-[18px] mr-1" />
              )}
              {isUploading
                ? aiExtractionAvailable
                  ? t("analyzingReceipt")
                  : t("uploading")
                : t("uploadReceipt")}
            </Button>
            <span className="text-sm text-on-surface/50">
              {isUploading
                ? t("processingReceiptHint")
                : t("uploadReceiptHint")}
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Paperclip className="h-[18px] w-[18px] text-primary" />
                <span className="text-sm text-on-surface font-medium">
                  {uploadedFile.fileName}
                </span>
                <span className="text-xs text-on-surface/50">
                  ({Math.round(uploadedFile.fileSize / 1024)} KB)
                </span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={handleRemoveAttachment}
              >
                <X className="h-4 w-4" />
                {t("removeAttachment")}
              </Button>
            </div>

            {showNoDataNotice && (
              <div
                role="status"
                className="flex items-start gap-3 rounded-lg bg-surface-container-high px-4 py-3"
              >
                <Info
                  aria-hidden="true"
                  className="h-5 w-5 text-on-surface-variant"
                />
                <div className="flex-1 space-y-1">
                  <p className="text-sm text-on-surface font-medium">
                    {t("receiptNoDataTitle")}
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    {t("receiptNoDataBody")}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label={t("dismiss")}
                  onClick={() => setShowNoDataNotice(false)}
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>
            )}

            {showAutofillPrompt && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg bg-primary/10 px-4 py-3">
                <Sparkles className="h-5 w-5 text-primary" />
                <span className="text-sm text-on-surface flex-1 min-w-48">
                  {t("autofillPrompt")}
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" type="button" onClick={handleApplyPanel}>
                    {t("autofillApply")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={handleDiscardPanel}
                  >
                    {t("autofillIgnore")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() => {
                      localStorage.setItem(
                        "receiptAutofillPreference",
                        "always",
                      );
                      if (extractResult) applyAutofill(extractResult);
                    }}
                  >
                    {t("autofillAlways")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {uploadMatch && (
        <ExpenseMatchPanel
          mode="upload"
          match={uploadMatch.view}
          hasFile={uploadedFile !== null}
          busy={isPending}
          error={addError}
          onOpen={handleOpenFromUpload}
          onAddFile={handleAddFile}
          onSeparate={handleUseAsNew}
        />
      )}

      {error && (
        <div
          role="alert"
          className="bg-error/10 text-error rounded-lg p-3 text-sm"
        >
          {error}
        </div>
      )}

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("supplier")}
        </h2>
        {/* Every answer of the tax ID check changes what is shown here: the
            contact button, the contact swap, its notice. The height of the
            fullest state is kept, so no answer pushes down a Save under the
            pointer. */}
        <div className="min-h-[12.5rem] space-y-4 sm:min-h-[9.5rem]">
          {contactId && selectedContact ? (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-container-low px-3.5 py-3 border border-outline/15">
              <div className="flex flex-col min-w-0">
                <span className="text-sm font-medium text-on-surface truncate">
                  {selectedContact.displayName}
                </span>
                {selectedContact.vatNumber && (
                  <span className="text-xs text-on-surface-variant font-mono tracking-tight truncate">
                    {selectedContact.vatNumber}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  handleSupplierEdit(null);
                  setContactId("");
                  setSupplierName("");
                  setSupplierVat("");
                  setVatMatchChecked(null);
                }}
                className="shrink-0 text-xs text-on-surface-variant hover:text-on-surface px-2 py-1 rounded hover:bg-surface-container-high transition-colors"
              >
                {tCommon("clear")}
              </button>
            </div>
          ) : (
            <>
              <div className={fieldWrapperClass("supplierName")}>
                <SupplierCombobox
                  value={supplierName}
                  onChange={(v) => {
                    handleSupplierEdit("supplierName");
                    setSupplierName(v);
                  }}
                  onSelect={(c) => {
                    handleSupplierEdit(null);
                    setContactId(c.id);
                    setSupplierName(c.displayName);
                    setSupplierVat(c.vatNumber ?? "");
                    const full = contacts.find((cc) => cc.id === c.id);
                    if (full?.defaultCurrency)
                      setCurrencyCode(full.defaultCurrency);
                  }}
                  contacts={contacts}
                  placeholder={t("selectOrTypeSupplier")}
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <div
                  className={`sm:w-[60%] ${fieldWrapperClass("supplierVat")}`}
                >
                  <Input
                    value={supplierVat}
                    onChange={(e) => {
                      handleSupplierEdit("supplierVat");
                      setSupplierVat(e.target.value);
                    }}
                    placeholder={tContacts("vatNumber")}
                    inputMode="text"
                  />
                </div>
                {isCountrySupportedByAnySource(
                  detectCountryFromTaxId(supplierVat.trim(), orgCountryCode),
                ) && (
                  <button
                    type="button"
                    onClick={handleSupplierLookup}
                    disabled={supplierLookupPending}
                    className="sm:w-[40%] h-10 px-3 rounded-md bg-surface-container-high text-on-surface font-label text-sm hover:bg-surface-container-highest transition-colors disabled:opacity-60 whitespace-nowrap"
                  >
                    {supplierLookupPending ? "..." : tContacts("vatLookup")}
                  </button>
                )}
              </div>
              {supplierName.trim() &&
                supplierVat.trim() &&
                vatMatchChecked ===
                  supplierVat.trim().replace(/\s/g, "").toUpperCase() && (
                  <button
                    type="button"
                    onClick={() => setQuickCreateOpen(true)}
                    className="group flex items-center gap-2 min-w-0 max-w-full self-start rounded-md bg-primary/5 px-3 py-2 text-sm text-primary hover:bg-primary/10 transition-colors"
                  >
                    <Sparkles className="h-4 w-4 opacity-70 group-hover:opacity-100 shrink-0 transition-opacity" />
                    <span className="min-w-0 truncate">
                      {t("addAsContact", { name: supplierName.trim() })}
                    </span>
                  </button>
                )}
            </>
          )}
          {vatMatchToast && (
            <p
              role="status"
              className="rounded-md border border-tertiary/20 bg-tertiary/10 px-3 py-2 text-xs text-tertiary truncate"
            >
              {t("vatMatchedSwitching", { name: vatMatchToast })}
            </p>
          )}
        </div>
      </div>
      <ContactQuickCreateDialog
        open={quickCreateOpen}
        onOpenChange={setQuickCreateOpen}
        prefill={{
          supplierName,
          supplierVat,
        }}
        createSupplierContact={createSupplierContact}
        onSaved={(c) => {
          setContactId(c.id);
          setSupplierName(c.displayName);
          setSupplierVat(c.vatNumber ?? "");
        }}
      />

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("details")}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("category")} <span className="text-tertiary">*</span>
            </label>
            {categories.length === 0 ? (
              <EmptyEntityHint
                message={t("noCategoriesYet")}
                ctaLabel={t("manageCategories")}
                ctaHref="/expenses/categories"
              />
            ) : (
              <div className={fieldWrapperClass("categoryId")}>
                <CategoryCombobox
                  value={categoryId || undefined}
                  onChange={(v) => {
                    handleExitFieldPreview("categoryId");
                    handleCategoryChange(v);
                  }}
                  categories={categories.map((c) => ({
                    id: c.id,
                    name: c.name,
                    groupCode: c.groupCode,
                  }))}
                  groupNameForLocale={(code) => {
                    const g = groups.find((gr) => gr.code === code);
                    if (!g) return code;
                    return `${GROUP_TYPE_MARKER[g.type]} ${groupNameForLocale(g)}`;
                  }}
                />
                <input
                  type="hidden"
                  name="categoryId"
                  value={categoryId ?? ""}
                />
              </div>
            )}
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("supplierInvoiceNumber")}
            </label>
            <div className={fieldWrapperClass("supplierInvoiceNumber")}>
              <Input
                value={supplierInvoiceNumber}
                onChange={(e) => {
                  handleExitFieldPreview("supplierInvoiceNumber");
                  setSupplierInvoiceNumber(e.target.value);
                }}
                maxLength={100}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("expenseDate")} <span className="text-tertiary">*</span>
            </label>
            <div className={fieldWrapperClass("expenseDate")}>
              <DatePicker
                value={expenseDate ? parseISO(expenseDate) : undefined}
                onChange={(d) => {
                  handleExitFieldPreview("expenseDate");
                  setDateTouched(true);
                  setExpenseDate(d ? format(d, "yyyy-MM-dd") : "");
                }}
                ariaLabel={t("expenseDate")}
                clearable
                invalid={attempts > 0 && !expenseDate}
                ariaDescribedBy="expense-date-error"
              />
            </div>
            {attempts > 0 && !expenseDate && (
              <p
                id="expense-date-error"
                role="alert"
                className="mt-1 text-xs text-error"
              >
                {t("dateRequired")}
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("paymentDate")}
            </label>
            <DatePicker
              value={paymentDate ? parseISO(paymentDate) : undefined}
              onChange={(d) => setPaymentDate(d ? format(d, "yyyy-MM-dd") : "")}
              ariaLabel={t("paymentDate")}
              clearable
            />
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("currency")}
            </label>
            <div className={fieldWrapperClass("currencyCode")}>
              <CurrencyCombobox
                value={currencyCode as SupportedCurrencyCode}
                onChange={(v) => {
                  handleExitFieldPreview("currencyCode");
                  setCurrencyTouched(true);
                  setCurrencyCode(v);
                }}
                name="currencyCode"
                defaultCurrency={defaultCurrency as SupportedCurrencyCode}
              />
            </div>
            {currencyCode !== defaultCurrency &&
              rateInfo &&
              !rateInfo.staleFallback && (
                <p className="text-on-surface-variant text-xs mt-1">
                  {tCommon("rateHint", {
                    from: currencyCode,
                    to: defaultCurrency,
                    rate: rateInfo.rate.toFixed(4),
                    date: rateInfo.effectiveDate,
                  })}
                </p>
              )}
            {currencyCode !== defaultCurrency && rateInfo?.staleFallback && (
              <p className="text-warning text-xs mt-1">
                {tCommon("rateHintStale", { date: rateInfo.effectiveDate })}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="bg-surface-container rounded-xl p-6">
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <h2 className="font-headline text-lg font-semibold text-on-surface">
              {t("lineItems")} <span className="text-tertiary">*</span>
            </h2>
            {items.length === 0 && (
              <p className="text-sm text-on-surface/50">{t("itemRequired")}</p>
            )}
          </div>
          <label
            htmlFor="usesInclusiveTax"
            className="flex items-center gap-2 text-sm text-on-surface-variant"
          >
            <Checkbox
              id="usesInclusiveTax"
              checked={usesInclusiveTax}
              onCheckedChange={(v) => {
                setUsesInclusiveTax(v === true);
                setInclusiveTouched(true);
              }}
            />
            {t("inclusiveTax")}
          </label>
        </div>
        {notice && (
          <ReceiptNoticeBox
            notice={notice}
            currencyCode={currencyCode}
            onDismissRefused={() =>
              setReceiptPrinted((prev) =>
                prev ? { ...prev, refusedDismissed: true } : prev,
              )
            }
          />
        )}
        <LineItemsBuilder
          items={items}
          onChange={setItems}
          products={[]}
          defaultTaxRate={defaultTaxRate}
          usesInclusiveTax={usesInclusiveTax}
          currencyCode={currencyCode}
          previewIds={previewLineItems}
          onItemEdit={handleExitItemPreview}
          showDescription={false}
          lineErrors={attempts ? lineErrors : null}
          emptyRateHint={{
            message: (id) =>
              receiptPrinted?.unratedIds.has(id)
                ? t("rateMissing")
                : t("rateEmpty"),
            useLabel: t("rateUseDefault", { rate: defaultTaxRate }),
            noVatLabel: t("rateNone"),
          }}
        />
      </div>

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("description")}
          </label>
          <div className={fieldWrapperClass("description")}>
            <textarea
              value={description}
              onChange={(e) => {
                handleExitFieldPreview("description");
                setDescription(e.target.value);
              }}
              onFocus={() => handleExitFieldPreview("description")}
              rows={3}
              className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
            />
          </div>
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("notes")}
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
          />
        </div>
      </div>

      <RequiredFieldsHint />
      {match && (
        <ExpenseMatchPanel
          match={match}
          hasFile={uploadedFile !== null}
          busy={isPending}
          error={uploadMatch ? null : addError}
          onOpen={(item) =>
            router.push(
              item.type === "expense" ? `/expenses/${item.id}` : "/inbox",
            )
          }
          onAddFile={handleAddFile}
          onSeparate={() => handleSubmit(true)}
        />
      )}
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          type="button"
          disabled={isPending || !isDirty}
          onClick={() => setClearDialogOpen(true)}
        >
          {t("clearAll")}
        </Button>
        {/* Saving now would leave the file out and in the temp folder. */}
        <Button
          onClick={() => handleSubmit()}
          disabled={isPending || isUploading}
          data-testid="expense-save"
        >
          {isPending ? t("saving") : isUploading ? t("uploading") : t("save")}
        </Button>
      </div>

      <Dialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("clearAllTitle")}</DialogTitle>
            <DialogDescription>{t("clearAllDescription")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              onClick={() => setClearDialogOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleClearAll}
            >
              {tCommon("discard")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
