"use client";

import { useEffect, useRef } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import type { CapabilityOutput } from "@/lib/capabilities";
import type { Difference } from "@/lib/inbox/reconcile-types";
import { differenceLine } from "../../documents/difference-line";
import { formatAmount } from "../../documents/format-amount";
import { formatDay } from "../../documents/format-day";

/** What `check_bill_match` found. */
export type BillMatch = NonNullable<
  CapabilityOutput<"check_bill_match">["match"]
>;
type Item = BillMatch["items"][number];

/** The engine's `ours` is the stored document; the panel's "yours" is what was typed. */
const typedFirst = (d: Difference): Difference => ({
  field: d.field,
  ours: d.theirs,
  theirs: d.ours,
});

/** The title of a match and one line per field that differs from what was typed. */
function useMatchWords(fromReceipt: readonly string[]) {
  const t = useTranslations("expenses");
  const format = useFormatter();
  const numberFormat = useNumberFormat();
  const day = (iso: string | null) => formatDay(iso, format);
  return (item: Item) => {
    const typed = item.differences.map(typedFirst);
    return {
      title: t("match.item", {
        number: item.number ?? "-",
        day: day(item.day) ?? "-",
        amount: item.amount
          ? formatAmount(item.amount, item.currency, numberFormat)
          : "-",
      }),
      lines: typed.map((d) =>
        differenceLine(
          t,
          d,
          typed,
          item.currency,
          { numberFormat, day },
          fromReceipt.includes(d.field) ? "match.receiptDiff" : "match.diff",
        ),
      ),
    };
  };
}

interface ExpenseMatchPanelProps {
  match: BillMatch;
  /** Differences whose value is the receipt's; the others are what the user typed. */
  fromReceipt?: readonly string[];
  /** A file is attached to the form, so it can be added to the expense found. */
  hasFile: boolean;
  busy: boolean;
  /** "upload": a receipt was just read and the form is not filled in yet. */
  mode?: "typed" | "upload";
  /** Why a file was refused, shown next to the buttons. */
  error?: string | null;
  /** A waiting record has no expense page: the caller sends the user to the inbox. */
  onOpen: (item: Item) => void;
  onAddFile: (expenseId: string) => void;
  onSeparate: () => void;
}

/** The documents a typed expense matches, with what to do about it. */
export function ExpenseMatchPanel({
  match,
  fromReceipt = [],
  hasFile,
  busy,
  mode = "typed",
  error = null,
  onOpen,
  onAddFile,
  onSeparate,
}: ExpenseMatchPanelProps) {
  const t = useTranslations("expenses.match");
  const tUpload = useTranslations("expenses.upload");
  const words = useMatchWords(fromReceipt);
  const [only] = match.items;
  const canAddFile =
    hasFile &&
    match.kind === "same" &&
    match.items.length === 1 &&
    only.type === "expense";
  const panel = useRef<HTMLDivElement>(null);
  // The panel appears below the Save button, often off screen: bring it into
  // view and move focus to it so keyboard and screen reader users reach it.
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "center" });
    panel.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="alert"
      data-testid="expense-match-panel"
      className="bg-surface-container rounded-xl p-6 space-y-4"
    >
      <p className="text-sm font-medium text-on-surface">{t(match.intro)}</p>
      {mode === "upload" && (
        <p className="text-xs text-on-surface-variant">{tUpload("hint")}</p>
      )}
      <ul className="space-y-3">
        {match.items.map((item) => {
          const { title, lines } = words(item);
          return (
            <li key={`${item.type}-${item.id}`} className="space-y-1">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-on-surface">{title}</span>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={busy}
                  onClick={() => onOpen(item)}
                >
                  {t("openIt")}
                </Button>
              </div>
              {lines.map((line) => (
                <p key={line} className="text-xs text-on-surface-variant">
                  {line}
                </p>
              ))}
            </li>
          );
        })}
      </ul>
      {match.more > 0 && (
        <p className="text-xs text-on-surface-variant">
          {t("more", { count: match.more })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canAddFile && (
          <Button
            type="button"
            disabled={busy}
            onClick={() => onAddFile(only.id)}
          >
            {t("addFile")}
          </Button>
        )}
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={onSeparate}
        >
          {mode === "upload" ? tUpload("useAsNew") : t("separate")}
        </Button>
      </div>
      {error && <p className="text-sm text-error">{error}</p>}
    </div>
  );
}
