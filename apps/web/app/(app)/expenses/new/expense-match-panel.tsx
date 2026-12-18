"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { MatchView } from "../match-view";

interface ExpenseMatchPanelProps {
  match: MatchView;
  busy: boolean;
  /** A waiting record has no expense page: the caller sends the user to the inbox. */
  onOpen: (item: MatchView["items"][number]) => void;
  onSeparate: () => void;
}

/** The documents a typed expense matches, with what to do about it. */
export function ExpenseMatchPanel({
  match,
  busy,
  onOpen,
  onSeparate,
}: ExpenseMatchPanelProps) {
  const t = useTranslations("expenses.match");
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
          </li>
        ))}
      </ul>
      {match.more > 0 && (
        <p className="text-xs text-on-surface-variant">
          {t("more", { count: match.more })}
        </p>
      )}
      <Button
        variant="outline"
        type="button"
        disabled={busy}
        onClick={onSeparate}
      >
        {t("separate")}
      </Button>
    </div>
  );
}
