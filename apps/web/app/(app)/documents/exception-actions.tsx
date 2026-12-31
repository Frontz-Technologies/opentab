"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { isForbidden } from "@/components/forms/is-forbidden";
import type { CardButton, SourceChange } from "@/lib/inbox";
import type { CategoryOption } from "./category-picker";
import { RowExtras, hasRowExtras } from "./row-extras";
import { ConfirmDialog, type ConfirmKind } from "./confirm-dialog";
import {
  confirmDuplicate,
  createExpenseFromRecord,
  ignoreRecord,
  keepMine,
  markDifferent,
  markFlagDone,
  markNoVat,
  sameDocument,
  notDuplicate,
  applySourceValues,
} from "./actions";
import { NameSupplier } from "./name-supplier";
import type { SupplierOption } from "./supplier-options";
import { voidPayment } from "../invoices/sale-actions";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import { useSaleRun } from "./sale-run";

type Outcome = Awaited<ReturnType<typeof markNoVat>>;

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
    return inboxItemId ? () => ignoreRecord(inboxItemId) : null;
  }
  if (!flagId) return null;
  if (kind === "done") return () => markFlagDone(flagId);
  if (kind === "sameDocument") {
    if (!voids) return null;
    const { staysId, goesId } = voids;
    return () => sameDocument(flagId, { staysId, goesId });
  }
  return change ? () => applySourceValues(flagId, change) : null;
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
  const tCommon = useTranslations("common");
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
      if (outcome.success) {
        toast.success(outcome.existing ? t("result.alreadyExists") : done);
      } else if (outcome.error === "unsupported" && outcome.reason) {
        // A duplicate found is a warning for the user to decide, not a failure.
        const show =
          outcome.reason === "duplicate_found" ||
          outcome.reason === "amount_mismatch" ||
          outcome.reason === "draft_edited" ||
          outcome.reason === "source_review"
            ? toast.info
            : toast.error;
        show(t(`notDraftable.${outcome.reason}`));
      } else if (isForbidden(outcome)) {
        toast.error(tCommon("noPermission"));
      } else if (outcome.error === "changed") {
        toast.error(t("result.changed"));
      } else if (outcome.error === "payments_changed") {
        toast.error(t("result.paymentsChanged"));
      } else if (outcome.error === "unsupported") {
        toast.error(t("result.unsupported"));
      } else if (outcome.error === "invalid") {
        toast.error(t("result.error"));
      } else {
        toast.error(t("result.notFound"));
      }
      setConfirmOpen(false);
      router.refresh();
    });
  }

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
          onClick: () => run(() => keepMine(id), t("result.done")),
        };
      case "not_duplicate":
        return {
          label: t("action.notDuplicate"),
          onClick: unread
            ? openForm
            : () => run(() => notDuplicate(id), t("result.created")),
        };
      case "is_duplicate":
        return {
          label: t("action.itIsDuplicate"),
          onClick: () => run(() => confirmDuplicate(id), t("result.done")),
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
            : () => run(() => sameDocument(id), t("result.sameDocument")),
        };
      case "different":
        return {
          label: t("action.different"),
          onClick: () => run(() => markDifferent(id), t("result.done")),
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
      onClick: () => run(() => markNoVat(expenseId), t("result.done")),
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
                () => createExpenseFromRecord(inboxItemId),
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
