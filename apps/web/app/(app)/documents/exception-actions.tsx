"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { isForbidden } from "@/components/forms/is-forbidden";
import type { CardButton, SourceChange } from "@/lib/documents";
import type { CategoryOption } from "./category-picker";
import { RowExtras, hasRowExtras } from "./row-extras";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { voidBillPayment } from "../expenses/bill-actions";

type Outcome = Awaited<ReturnType<typeof markNoVat>>;

export interface ExceptionActionsProps {
  kind: string;
  flagId: string | null;
  /** The buttons of an open flag, decided on the server (`cardButtons`). */
  buttons: CardButton[];
  expenseId: string | null;
  inboundDocumentId: string | null;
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
}

type RowButton = { label: string; onClick: () => void };

/** The decisions that leave the list only after a confirm dialog. */
type ConfirmKind = "ignore" | "done" | "useSource" | "undo";

/** The buttons for one to-do row. Only client component of the page. */
export function ExceptionActions(props: ExceptionActionsProps) {
  const t = useTranslations("documents");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // One confirm dialog serves the ways of leaving the list without a decision
  // and the one that replaces the user's lines.
  const [confirm, setConfirmKind] = useState<ConfirmKind>("ignore");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Snapshot at click: a refresh while open must not swap in unseen values. The
  // action's refresh drops useSource from the closing dialog.
  const [snapshot, setSnapshot] = useState<
    { change: SourceChange; shown: SourceChange } | undefined
  >();
  const askConfirm = (kind: ConfirmKind) => {
    setConfirmKind(kind);
    setSnapshot(props.useSource ?? undefined);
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

  // A mail file nobody read: its bill is typed in the form, beside the file.
  const unread =
    !!props.readState &&
    props.readState !== "reading" &&
    !!props.inboundDocumentId;
  const openForm = () =>
    router.push(`/expenses/new?inbox=${props.inboundDocumentId}`);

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
          onClick: () => run(() => sameDocument(id), t("result.sameDocument")),
        };
      case "different":
        return {
          label: t("action.different"),
          onClick: () => run(() => markDifferent(id), t("result.done")),
        };
    }
  };

  const { flagId, expenseId, inboundDocumentId, undo } = props;
  const buttons: RowButton[] = [];
  if (undo) {
    buttons.push({
      label: t("action.undo"),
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
  if (props.kind === "unprocessed_source_record" && inboundDocumentId) {
    if (!props.draftBlockedBy) {
      buttons.push({
        label: t("action.createExpense"),
        onClick: unread
          ? openForm
          : () =>
              run(
                () => createExpenseFromRecord(inboundDocumentId),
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

  /** Voiding the payment closes its question in the same step. */
  async function undoPayment(paid: { paymentId: string; documentId: string }) {
    const result = await voidBillPayment({
      id: paid.paymentId,
      documentId: paid.documentId,
    });
    if (result.ok) return { success: true as const };
    const error = result.key === "noPermission" ? "forbidden" : "unsupported";
    return { success: false as const, error: error as "forbidden" };
  }

  function confirmAction() {
    if (confirm === "undo" && undo) {
      run(() => undoPayment(undo), t("result.done"));
    } else if (confirm === "useSource" && flagId && snapshot) {
      const { change } = snapshot;
      run(() => applySourceValues(flagId, change), t("result.done"));
    } else if (confirm === "done" && flagId) {
      run(() => markFlagDone(flagId), t("result.done"));
    } else if (confirm === "ignore" && inboundDocumentId) {
      run(() => ignoreRecord(inboundDocumentId), t("result.ignored"));
    }
  }

  const extras = hasRowExtras(props.kind, expenseId);
  const nameable =
    props.kind === "unprocessed_source_record" &&
    props.draftBlockedBy === "supplier_required"
      ? inboundDocumentId
      : null;
  if (buttons.length === 0 && !props.draftBlockedBy && !extras) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <RowExtras
          kind={props.kind}
          expenseId={expenseId}
          categories={props.categories ?? []}
        />
        {nameable && (
          <NameSupplier itemId={nameable} suppliers={props.suppliers ?? []} />
        )}
        {buttons.map((b, i) => (
          <Button
            key={b.label}
            size="sm"
            variant={i === 0 ? "default" : "outline"}
            disabled={pending}
            onClick={b.onClick}
            data-testid={
              b.label === t("action.undo") ? "card-undo-payment" : undefined
            }
          >
            {b.label}
          </Button>
        ))}
      </div>
      {props.kind === "unprocessed_source_record" && props.draftBlockedBy ? (
        <p className="text-xs text-on-surface/60">
          {t(`notDraftable.${props.draftBlockedBy}`)}
        </p>
      ) : null}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader className="pr-8">
            <DialogTitle>{t(`action.${confirm}Title`)}</DialogTitle>
            <DialogDescription>
              {t(`action.${confirm}Body`, { ...snapshot?.shown })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmOpen(false)}
            >
              {t("action.cancel")}
            </Button>
            <Button disabled={pending} onClick={confirmAction}>
              {t(`action.${confirm === "done" ? "markDone" : confirm}`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
