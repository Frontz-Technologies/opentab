"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { MatchView } from "../match-view";

interface ExpenseMatchPanelProps {
  match: MatchView;
  /** A file is attached to the form, so it can be added to the expense found. */
  hasFile: boolean;
  busy: boolean;
  /** "upload": a receipt was just read and the form is not filled in yet. */
  mode?: "typed" | "upload";
  /** Why a file was refused, shown next to the buttons. */
  error?: string | null;
  /** A waiting record has no expense page: the caller sends the user to the inbox. */
  onOpen: (item: MatchView["items"][number]) => void;
  onAddFile: (expenseId: string) => void;
  onSeparate: () => void;
}

/** The documents a typed expense matches, with what to do about it. */
export function ExpenseMatchPanel({
  match,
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
      <p className="text-sm font-medium text-on-surface">{match.intro}</p>
      {mode === "upload" && (
        <p className="text-xs text-on-surface-variant">{tUpload("hint")}</p>
      )}
      <ul className="space-y-3">
        {match.items.map((item) => (
          <li key={`${item.type}-${item.id}`} className="space-y-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-on-surface">{item.title}</span>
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
            {item.lines.map((line) => (
              <p key={line} className="text-xs text-on-surface-variant">
                {line}
              </p>
            ))}
          </li>
        ))}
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
