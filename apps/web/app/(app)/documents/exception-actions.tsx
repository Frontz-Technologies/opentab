"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
   * What "Use myDATA values" would change, set only when the server would
   * accept it: the amounts to send back (`change`) and the same, formatted,
   * for the confirm dialog (`shown`).
   */
  useSource?: { change: SourceChange; shown: SourceChange } | null;
  /** Active categories, for the "missing category" row. */
  categories?: CategoryOption[];
}

type RowButton = { label: string; onClick: () => void };

/** The decisions that leave the list only after a confirm dialog. */
type ConfirmKind = "ignore" | "done" | "useSource";

/** The buttons for one to-do row. Only client component of the page. */
export function ExceptionActions(props: ExceptionActionsProps) {
  const t = useTranslations("documents");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // One confirm dialog serves the ways of leaving the list without a decision
  // and the one that replaces the user's lines.
  const [confirm, setConfirmKind] = useState<ConfirmKind>("ignore");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // The amounts the dialog shows and the change it applies are kept from the
  // click: a refresh while it is open must not swap in values the user never
  // saw, and the action's refresh drops `useSource` from the closing dialog.
  const [snapshot, setSnapshot] = useState<
    { change: SourceChange; shown: SourceChange } | undefined
  >();
  const askConfirm = (kind: ConfirmKind) => {
    setConfirmKind(kind);
    setSnapshot(props.useSource ?? undefined);
    setConfirmOpen(true);
  };

  function run(call: () => Promise<Outcome>, done: string, edit = false) {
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
        if (edit && !outcome.existing && outcome.expenseId) {
          router.push(`/expenses/${outcome.expenseId}/edit`);
        }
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
      } else if (outcome.error === "forbidden") {
        toast.error(t("result.forbidden"));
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
          onClick: () =>
            run(
              () => notDuplicate(id),
              t("result.created"),
              // An unread file is drafted with no amount: the user types it.
              Boolean(props.readState),
            ),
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

  const { flagId, expenseId, inboundDocumentId } = props;
  const buttons: RowButton[] = [];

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
        onClick: () =>
          run(
            () => createExpenseFromRecord(inboundDocumentId),
            t("result.created"),
            Boolean(props.readState),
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
    if (confirm === "useSource" && flagId && snapshot) {
      const { change } = snapshot;
      run(() => applySourceValues(flagId, change), t("result.done"));
    } else if (confirm === "done" && flagId) {
      run(() => markFlagDone(flagId), t("result.done"));
    } else if (confirm === "ignore" && inboundDocumentId) {
      run(() => ignoreRecord(inboundDocumentId), t("result.ignored"));
    }
  }

  const extras = hasRowExtras(props.kind, expenseId);
  if (buttons.length === 0 && !props.draftBlockedBy && !extras) return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <RowExtras
          kind={props.kind}
          expenseId={expenseId}
          categories={props.categories ?? []}
        />
        {buttons.map((b, i) => (
          <Button
            key={b.label}
            size="sm"
            variant={i === 0 ? "default" : "outline"}
            disabled={pending}
            onClick={b.onClick}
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
