"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useRefusal } from "@/components/forms/use-refusal";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import type { CardButton, SourceChange } from "@/lib/inbox";
import type { CategoryOption } from "./category-picker";
import { RowExtras, hasRowExtras } from "./row-extras";
import { ConfirmDialog, type ConfirmKind } from "./confirm-dialog";
import {
  confirmNoVat,
  createBillFromRecord,
  ignoreInboxItem,
  resolveInboxFlag,
} from "./actions";
import { NameSupplier } from "./name-supplier";
import type { SupplierOption } from "./supplier-options";
import { voidPayment } from "../invoices/sale-actions";
import { useSaleRun } from "./sale-run";

type Outcome = Awaited<
  ReturnType<
    | typeof resolveInboxFlag
    | typeof confirmNoVat
    | typeof createBillFromRecord
    | typeof ignoreInboxItem
  >
>;

export interface ExceptionActionsProps {
  kind: string;
  flagId: string | null;
  /** The buttons of an open flag, decided on the server (`cardButtons`). */
  buttons: CardButton[];
  expenseId: string | null;
  /** Of the expense a fix row is about. */
  documentKind?: "bill" | "supplier_credit";
  inboxItemId: string | null;
  /** Why "Create expense" is not offered for a source record, if it is not. */
  draftBlockedBy: string | null;
  /** A mail file nobody read: after "Create expense" the user types the amount. */
  readState?: string | null;
  /**
   * Amounts "Use myDATA values" would apply, set only when the server would
   * accept it: change to send, shown formatted for the confirm dialog.
   */
  useSource?: { change: SourceChange; shown: SourceChange } | null;
  /** Active categories, for the "missing category" row. */
  categories?: CategoryOption[];
  /** The contacts "Name the supplier" offers. */
  suppliers?: SupplierOption[];
  /** A doubted payment: what "Undo" takes back. */
  undo?: { paymentId: string; documentId: string } | null;
  /** The typed payments "Same document" keeps and voids, with the sentence that says so. */
  voids?: { staysId: string; goesId: string; text: string } | null;
}

type RowButton = { label: string; onClick: () => void; testId?: string };

/** A mail file nobody read: its bill is typed in the form, beside the file. */
const isUnread = (props: ExceptionActionsProps) =>
  !!props.readState && props.readState !== "reading" && !!props.inboxItemId;

/** The toast after a confirmed decision, when it is not "done". */
const DONE_TEXT: Partial<Record<ConfirmKind, string>> = {
  ignore: "result.ignored",
  sameDocument: "result.sameDocument",
};

/** What the dialog showed when it was opened. */
type Snapshot = {
  source?: ExceptionActionsProps["useSource"];
  voids?: ExceptionActionsProps["voids"];
};

/** What the dialog's body names. */
const shownInDialog = (kind: ConfirmKind, { source, voids }: Snapshot) =>
  kind === "sameDocument" ? { text: voids?.text ?? "" } : source?.shown;

/** The write a confirmed decision makes, or null when the row cannot make it. */
function confirmedCall(
  kind: ConfirmKind,
  { flagId, inboxItemId }: ExceptionActionsProps,
  { source, voids }: Snapshot,
): (() => Promise<Outcome>) | null {
  const change = source?.change;
  if (kind === "ignore") {
    return inboxItemId ? () => ignoreInboxItem({ inboxItemId }) : null;
  }
  if (!flagId) return null;
  if (kind === "done") {
    return () => resolveInboxFlag({ flagId, action: "dismiss" });
  }
  if (kind === "sameDocument") {
    if (!voids) return null;
    const { staysId, goesId } = voids;
    return () =>
      resolveInboxFlag({
        flagId,
        action: "same_document",
        confirmed: { staysId, goesId },
      });
  }
  return change
    ? () => resolveInboxFlag({ flagId, action: "use_source", shown: change })
    : null;
}

/** The record that waits for a person to name who is owed, or null. */
const nameableRecord = (props: ExceptionActionsProps) =>
  (props.kind === "unprocessed_source_record" || props.kind === "open_flag") &&
  props.draftBlockedBy === "supplier_required"
    ? props.inboxItemId
    : null;

/**
 * "Undo" of a doubted payment: voiding it closes its question in the same step.
 * A refusal is the books' own, with its dates.
 */
function useUndo(undo: ExceptionActionsProps["undo"], close: () => void) {
  const t = useTranslations("documents");
  const sale = useSaleRun(purchaseErrorKey);
  const run = () => {
    if (!undo) return;
    sale.run(
      () => voidPayment({ id: undo.paymentId }),
      () => {
        toast.success(t("result.done"));
        close();
      },
      close,
    );
  };
  return { run, pending: sale.pending };
}

type Answered = Extract<Outcome, { ok: true }>["data"];

/** The text of an answer that is not the plain success of its button. */
const ANSWER_TEXT: Partial<Record<Answered["kind"], string>> = {
  linked: "result.alreadyExists",
  changed: "result.changed",
  payments_changed: "result.paymentsChanged",
  busy: "result.busy",
  needs_supplier: "notDraftable.supplier_required",
};

/** Toasts what a button answered; `done` is the text of a plain success. */
function useAnswerToast() {
  const t = useTranslations("documents");
  const refusal = useRefusal(purchaseErrorKey);
  return (result: Outcome, done: string) => {
    if (!result.ok) {
      const why = result.error.issues?.find((i) => i.path === "reason");
      const key = `notDraftable.${why?.message}`;
      if (result.error.code === "not_found") toast.error(t("result.notFound"));
      else if (why?.message === "source_review") toast.info(t(key));
      else if (why?.message === "draft_edited") toast.info(t(key));
      else if (why && t.has(key)) toast.error(t(key));
      else if (why?.message === "unsupported") {
        toast.error(t("result.unsupported"));
      } else toast.error(refusal(result.error).text);
      return;
    }
    const { kind, reason } = result.data as Answered & { reason?: string };
    // A card raised is for the person to decide, not a failure.
    if (kind === "carded") return void toast.info(t(`notDraftable.${reason}`));
    const text = ANSWER_TEXT[kind];
    if (!text) toast.success(done);
    else if (kind === "linked") toast.success(t(text));
    else toast.error(t(text));
  };
}

/** Why a source record is not offered "Create expense". */
function BlockedReason({ kind, draftBlockedBy }: ExceptionActionsProps) {
  const t = useTranslations("documents");
  if (kind !== "unprocessed_source_record" || !draftBlockedBy) return null;
  return (
    <p className="text-xs text-on-surface/60">
      {t(`notDraftable.${draftBlockedBy}`)}
    </p>
  );
}

/** The buttons for one to-do row. Only client component of the page. */
export function ExceptionActions(props: ExceptionActionsProps) {
  const t = useTranslations("documents");
  const answer = useAnswerToast();
  const router = useRouter();
  const [running, startTransition] = useTransition();
  // One confirm dialog serves the ways of leaving the list without a decision
  // and the one that replaces the user's lines.
  const [confirm, setConfirmKind] = useState<ConfirmKind>("ignore");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const undoing = useUndo(props.undo, () => setConfirmOpen(false));
  const pending = running || undoing.pending;
  // Snapshot at click: a refresh while open must not swap in unseen values. The
  // action's refresh drops useSource and voids from the closing dialog.
  const [snapshot, setSnapshot] = useState<Snapshot>({});
  const askConfirm = (kind: ConfirmKind) => {
    setConfirmKind(kind);
    setSnapshot({ source: props.useSource, voids: props.voids });
    setConfirmOpen(true);
  };

  function run(call: () => Promise<Outcome>, done: string) {
    startTransition(async () => {
      let outcome: Outcome;
      try {
        outcome = await call();
      } catch {
        toast.error(t("result.error"));
        return;
      }
      answer(outcome, done);
      setConfirmOpen(false);
      router.refresh();
    });
  }

  const answerCard = (
    flagId: string,
    action:
      "keep" | "not_duplicate" | "duplicate" | "same_document" | "different",
    done: string,
  ) => run(() => resolveInboxFlag({ flagId, action }), done);

  const unread = isUnread(props);
  const openForm = () =>
    router.push(`/expenses/new?inbox=${props.inboxItemId}`);

  const flagButton = (button: CardButton, id: string): RowButton => {
    switch (button) {
      case "use_source":
        return {
          label: t("action.useSource"),
          onClick: () => askConfirm("useSource"),
        };
      case "keep_mine":
        return {
          label: t("action.keepMine"),
          onClick: () => answerCard(id, "keep", t("result.done")),
        };
      case "not_duplicate":
        return {
          label: t("action.notDuplicate"),
          onClick: unread
            ? openForm
            : () => answerCard(id, "not_duplicate", t("result.created")),
        };
      case "is_duplicate":
        return {
          label: t("action.itIsDuplicate"),
          onClick: () => answerCard(id, "duplicate", t("result.done")),
        };
      case "mark_done":
        return {
          label: t("action.markDone"),
          onClick: () => askConfirm("done"),
        };
      case "same_document":
        return {
          label: t("action.sameDocument"),
          onClick: props.voids
            ? () => askConfirm("sameDocument")
            : () => answerCard(id, "same_document", t("result.sameDocument")),
        };
      case "different":
        return {
          label: t("action.different"),
          onClick: () => answerCard(id, "different", t("result.done")),
        };
    }
  };

  const { flagId, expenseId, inboxItemId, undo } = props;
  const buttons: RowButton[] = [];
  if (undo) {
    buttons.push({
      label: t("action.undo"),
      testId: "card-undo-payment",
      onClick: () => askConfirm("undo"),
    });
  }

  if (props.kind === "open_flag" && flagId) {
    for (const button of props.buttons) {
      buttons.push(flagButton(button, flagId));
    }
  }
  if (props.kind === "expense_missing_vat" && expenseId) {
    buttons.push({
      label: t("action.markNoVat"),
      onClick: () =>
        run(() => confirmNoVat({ documentId: expenseId }), t("result.done")),
    });
  }
  if (props.kind === "unprocessed_source_record" && inboxItemId) {
    if (!props.draftBlockedBy) {
      buttons.push({
        label: t("action.createExpense"),
        onClick: unread
          ? openForm
          : () =>
              run(
                () => createBillFromRecord({ inboxItemId }),
                t("result.created"),
              ),
      });
    }
    // A file being read needs nothing from the user yet.
    if (props.draftBlockedBy !== "reading") {
      buttons.push({
        label: t("action.ignore"),
        onClick: () => askConfirm("ignore"),
      });
    }
  }

  function confirmAction() {
    if (confirm === "undo") return undoing.run();
    const call = confirmedCall(confirm, props, snapshot);
    const done = DONE_TEXT[confirm] ?? "result.done";
    if (call) run(call, t(done));
  }

  const extras = hasRowExtras(props.kind, expenseId);
  const nameable = nameableRecord(props);
  if (buttons.length === 0 && !props.draftBlockedBy && !extras) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <RowExtras
          kind={props.kind}
          expenseId={expenseId}
          documentKind={props.documentKind}
          categories={props.categories ?? []}
        />
        {nameable && (
          <NameSupplier itemId={nameable} suppliers={props.suppliers} />
        )}
        {buttons.map((b, i) => (
          <Button
            key={b.label}
            size="sm"
            variant={i === 0 ? "default" : "outline"}
            disabled={pending}
            onClick={b.onClick}
            data-testid={b.testId}
          >
            {b.label}
          </Button>
        ))}
      </div>
      <BlockedReason {...props} />
      <ConfirmDialog
        kind={confirm}
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        shown={shownInDialog(confirm, snapshot)}
        pending={pending}
        onConfirm={confirmAction}
      />
    </div>
  );
}
