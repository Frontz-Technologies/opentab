"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  useDocumentSubmit,
  type DocumentSaveResult,
} from "@/components/documents/use-document-submit";
import { useRefusal } from "@/components/forms/use-refusal";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import { inboxRefusalKey } from "../inbox-answer";
import {
  createBillAction,
  createInboxBillAction,
  createSupplierCreditAction,
  linkInboxFile,
  updateBillAction,
  type BillSaveResult,
  type BookedBill,
} from "../bill-actions";
import { addReceiptToDocument } from "../bill-receipt-actions";
import type { BillMatch } from "./expense-match-panel";
import {
  identityOfFields,
  isChosenForm,
  toValues,
  type BillFields,
  type BillStored,
} from "./form-values";

/** The saved document an edit writes to. */
export interface BillEdit {
  id: string;
  kind: "bill" | "supplier_credit";
  version: string;
  /** The form as it was opened: only what differs from it is sent. */
  opened: BillFields;
}

interface Options {
  stored: BillStored;
  baseCurrency: string;
  attemptId: string;
  fileId?: string;
  edit?: BillEdit;
  /** A new supplier credit: the bill it lowers, or none. */
  credit?: { billId?: string };
  /** The bill of a file waiting in the inbox: its item. */
  inboxId?: string;
}

/** Saving the expense form: new, edit or supplier credit, and the panel for one the user has already. */
export function useBillSave(options: Options) {
  const { stored, baseCurrency, attemptId, fileId, edit, credit, inboxId } =
    options;
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("saleErrors");
  const refusal = useRefusal(purchaseErrorKey);
  const router = useRouter();
  // The panel of an expense the typed one matches, with the form it was found
  // for: an edit of what identifies the document hides it.
  const [found, setFound] = useState<{ view: BillMatch; form: string } | null>(
    null,
  );
  // The form for which the user said "use it as a new expense".
  const [separateFor, setSeparateFor] = useState<BillFields | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, startAdding] = useTransition();
  // What identified the form of the running save.
  const sentForm = useRef("");
  // The bill that has the purchase of an inbox file already, with the form it
  // was found for.
  const [booked, setBooked] = useState<
    ({ id: string; form: string } & BookedBill) | null
  >(null);
  const submit = useDocumentSubmit<BillSaveResult>("/expenses", (result) => {
    if (result.ok) return false;
    if (result.key === "inboxBooked" && result.documentId) {
      const id = result.documentId;
      setBooked({ ...result.booked, id, form: sentForm.current });
      return true;
    }
    if (!result.match) return false;
    setFound({ view: result.match, form: sentForm.current });
    return true;
  });

  const values = (fields: BillFields) =>
    toValues(fields, stored, { attemptId, fileId }, baseCurrency);

  function send(fields: BillFields, separate: boolean) {
    const next = values(fields);
    if (edit) {
      const { opened, ...target } = edit;
      return () =>
        updateBillAction(next, { ...target, opened: values(opened) });
    }
    if (inboxId) {
      return () =>
        createInboxBillAction(next, inboxId, {
          isNew: separate,
          ...(credit && { credit: { billId: credit.billId } }),
        });
    }
    if (credit) {
      return () =>
        createSupplierCreditAction(next, credit.billId ?? null, { separate });
    }
    return () => createBillAction(next, { separate });
  }

  function save(fields: BillFields, separate = false) {
    setAddError(null);
    setFound(null);
    setBooked(null);
    sentForm.current = identityOfFields(fields);
    const asNew =
      separate || (!!separateFor && isChosenForm(separateFor, fields));
    submit.save(values(fields), send(fields, asNew));
  }

  /** "Add my file to it": the uploaded receipt goes to the expense the panel named. */
  function addFile(documentId: string) {
    if (!fileId) return;
    setAddError(null);
    startAdding(async () => {
      try {
        const result = await addReceiptToDocument({ documentId, fileId });
        if (result.ok) {
          router.push(`/expenses/${documentId}`);
        } else {
          setAddError(
            result.code === "forbidden"
              ? tCommon("noPermission")
              : t(`fileError.${result.code}` as "fileError.failed"),
          );
        }
      } catch {
        // Clicking again is safe: the same file on the same expense is added once.
        setAddError(t("match.unreachableAdd"));
      }
    });
  }

  /** "Add my file to it" of an inbox file. */
  function linkFile(billId: string) {
    if (!inboxId) return;
    setAddError(null);
    startAdding(async () => {
      try {
        const result = await linkInboxFile({ inboxItemId: inboxId, billId });
        if (!result.ok) setAddError(refusal(result.error).text);
        else if (result.data.kind === "saved") {
          router.push(`/expenses/${result.data.id}`);
        } else {
          setAddError(tErrors(inboxRefusalKey(result.data.kind) as "generic"));
        }
      } catch {
        setAddError(t("match.unreachableAdd"));
      }
    });
  }

  return {
    save,
    addFile,
    linkFile,
    /** The bill of the inbox panel, while the form is still the one it was found for. */
    bookedFor: (fields: BillFields) =>
      booked && booked.form === identityOfFields(fields) ? booked : null,
    addError,
    busy: submit.pending || adding,
    pending: submit.pending,
    outcome: submit.outcome as DocumentSaveResult | "lost" | null,
    /** The panel, only while the form is still the one it was found for. */
    matchFor: (fields: BillFields) =>
      found && found.form === identityOfFields(fields) ? found.view : null,
    chooseSeparate: setSeparateFor,
  };
}
