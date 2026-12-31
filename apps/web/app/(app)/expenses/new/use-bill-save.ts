"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  useDocumentSubmit,
  type Stop,
} from "@/components/documents/use-document-submit";
import { useRefusal } from "@/components/forms/use-refusal";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import { addDocumentFile, linkInboxFile } from "../bill-actions";
import { inboxErrorKey, inboxRefusalKey, inboxStop } from "../inbox-answer";
import {
  findMatch,
  readBill,
  sendBill,
  type BillRead,
  type BillSaved,
  type BookedBill,
} from "./bill-save";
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

/** The bill that has the purchase of an inbox file, with the form it was found for. */
type BookedPanel = ({ id: string; form: string } & BookedBill) | null;

/** The panel of an item booked since: it names that expense now. */
const bookedMeanwhile =
  (id: string, own?: boolean) =>
  (shown: BookedPanel): BookedPanel =>
    shown && { ...(shown.id === id ? shown : { form: shown.form }), id, own };

/** What an inbox booking answered when it saved nothing. */
function bookingStop(
  result: BillSaved,
  show: (booked: { id: string } & BookedBill) => void,
): Stop {
  if (!result.ok) return inboxStop(result.error);
  if (!("kind" in result.data)) return;
  const { kind, id, own, bill } = result.data;
  if (kind === "saved") return;
  if (kind === "booked" && id) {
    show({ ...bill, own, id });
    return true;
  }
  return { key: inboxRefusalKey(kind) };
}

/** Saving the expense form: new, edit or supplier credit, and the panel for one the user has already. */
export function useBillSave(options: Options) {
  const { stored, baseCurrency, attemptId, fileId, edit, credit, inboxId } =
    options;
  const t = useTranslations("expenses");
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
  const [booked, setBooked] = useState<BookedPanel>(null);
  const submit = useDocumentSubmit<BillSaved>("/expenses", stopOf);

  function stopOf(result: BillSaved) {
    // A saved document has a `kind` too: only the answer of a booking is read here.
    if (!inboxId) return;
    return bookingStop(result, (b) =>
      setBooked({ ...b, form: sentForm.current }),
    );
  }

  const values = (fields: BillFields) =>
    toValues(fields, stored, { attemptId, fileId }, baseCurrency);

  function save(fields: BillFields, separate = false) {
    setAddError(null);
    setFound(null);
    setBooked(null);
    sentForm.current = identityOfFields(fields);
    const asNew =
      separate || (!!separateFor && isChosenForm(separateFor, fields));
    const next = values(fields);
    const target = {
      baseCurrency,
      edit: edit && { ...edit, opened: values(edit.opened) },
      credit,
      inboxId,
    };
    let read: BillRead;
    submit.save(
      next,
      () => sendBill(read, target, asNew),
      async () => {
        const checked = readBill(next, target);
        if ("stop" in checked) return checked.stop;
        read = checked;
        // An edit is of a document already; an inbox booking checks by itself.
        if (edit || inboxId || asNew) return;
        const kind = credit ? "supplier_credit" : "bill";
        const found = await findMatch(read.form, kind);
        // Nothing is saved while it is not known whether the user has it.
        if (!found.ok) return purchaseErrorKey(found.error);
        const view = found.data.match;
        if (!view) return;
        setFound({ view, form: sentForm.current });
        return true;
      },
    );
  }

  /** "Add my file to it": the uploaded receipt goes to the expense the panel named. */
  function addFile(documentId: string) {
    if (!fileId) return;
    setAddError(null);
    startAdding(async () => {
      try {
        const result = await addDocumentFile({ documentId, fileId });
        const refused = result.ok ? undefined : refusal(result.error);
        // Clicking again after a lost answer finds it there: that is what was asked.
        if (!refused || refused.key === "alreadyAttached") {
          router.push(`/expenses/${documentId}`);
        } else {
          setAddError(refused.text);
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
        if (!result.ok) {
          const key = inboxErrorKey(result.error);
          setAddError(
            key ? tErrors(key as "generic") : refusal(result.error).text,
          );
        } else if (result.data.kind === "saved") {
          router.push(`/expenses/${result.data.id}`);
        } else if (result.data.kind === "booked" && result.data.id) {
          setBooked(bookedMeanwhile(result.data.id, result.data.own));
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
    outcome: submit.outcome,
    /** The panel, only while the form is still the one it was found for. */
    matchFor: (fields: BillFields) =>
      found && found.form === identityOfFields(fields) ? found.view : null,
    chooseSeparate: setSeparateFor,
  };
}
