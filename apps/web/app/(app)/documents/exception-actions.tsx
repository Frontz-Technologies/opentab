"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
  markFlagDone,
  markNoVat,
  notDuplicate,
  applySourceValues,
} from "./actions";

type Outcome = Awaited<ReturnType<typeof markNoVat>>;

export interface ExceptionActionsProps {
  kind: string;
  flagId: string | null;
  flagKind: string | null;
  expenseId: string | null;
  inboundDocumentId: string | null;
  /** Why "Create expense" is not offered for a source record, if it is not. */
  draftBlockedBy: string | null;
  /** A mail file nobody read: after "Create expense" the user types the amount. */
  readState?: string | null;
  /** Where the record behind the row came from. Only the tax office may overwrite amounts. */
  recordSource?: string | null;
  /** The server would refuse "Use myDATA values": a person decides the VAT. */
  needsPerson?: boolean;
  /** Active categories, for the "missing category" row. */
  categories?: CategoryOption[];
}

/**
 * A transmitted record only has an expense to overwrite when it is a purchase
 * (a sale is matched with invoices); the server checks it too.
 */
function canUseSource(
  recordSource: string | null | undefined,
  expenseId: string | null | undefined,
  needsPerson: boolean | undefined,
): boolean {
  if (needsPerson) return false;
  return (
    recordSource === "mydata_received" ||
    (recordSource === "mydata_transmitted" && !!expenseId)
  );
}

type RowButton = { label: string; onClick: () => void };

/**
 * The buttons of an amount-mismatch flag. With no expense there is nothing of
 * the user's to keep: the flag is closed and the record ignored, which "Mark as
 * done" says out loud.
 */
function mismatchButtons(
  props: ExceptionActionsProps,
  flagId: string,
  t: ReturnType<typeof useTranslations>,
  run: (call: () => Promise<Outcome>, done: string) => void,
  askConfirm: (kind: "ignore" | "done") => void,
): RowButton[] {
  const useSource = {
    label: t("action.useSource"),
    onClick: () => run(() => applySourceValues(flagId), t("result.done")),
  };
  const decide = props.expenseId
    ? {
        label: t("action.keepMine"),
        onClick: () => run(() => keepMine(flagId), t("result.done")),
      }
    : { label: t("action.markDone"), onClick: () => askConfirm("done") };
  return canUseSource(props.recordSource, props.expenseId, props.needsPerson)
    ? [useSource, decide]
    : [decide];
}

/** The buttons for one to-do row. Only client component of the page. */
export function ExceptionActions(props: ExceptionActionsProps) {
  const t = useTranslations("documents");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // One confirm dialog serves both ways of leaving the list without a decision.
  const [confirm, setConfirmKind] = useState<"ignore" | "done">("ignore");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const askConfirm = (kind: "ignore" | "done") => {
    setConfirmKind(kind);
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
          outcome.reason === "reverse_charge_vat"
            ? toast.info
            : toast.error;
        show(t(`notDraftable.${outcome.reason}`));
      } else if (outcome.error === "forbidden") {
        toast.error(t("result.forbidden"));
      } else if (outcome.error === "unsupported") {
        toast.error(t("result.unsupported"));
      } else {
        toast.error(t("result.notFound"));
      }
      setConfirmOpen(false);
      router.refresh();
    });
  }

  const { flagId, expenseId, inboundDocumentId } = props;
  const buttons: RowButton[] = [];

  if (props.kind === "open_flag" && flagId) {
    if (props.flagKind === "amount_mismatch") {
      buttons.push(...mismatchButtons(props, flagId, t, run, askConfirm));
    } else if (props.flagKind === "possible_duplicate") {
      buttons.push(
        {
          label: t("action.notDuplicate"),
          onClick: () =>
            run(
              () => notDuplicate(flagId),
              t("result.created"),
              // An unread file is drafted with no amount: the user types it.
              Boolean(props.readState),
            ),
        },
        {
          label: t("action.itIsDuplicate"),
          onClick: () => run(() => confirmDuplicate(flagId), t("result.done")),
        },
      );
    } else {
      buttons.push({
        label: t("action.markDone"),
        onClick: () => askConfirm("done"),
      });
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
    if (confirm === "done" && flagId) {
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
          <DialogHeader>
            <DialogTitle>{t(`action.${confirm}Title`)}</DialogTitle>
            <DialogDescription>{t(`action.${confirm}Body`)}</DialogDescription>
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
              {confirm === "done" ? t("action.markDone") : t("action.ignore")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
