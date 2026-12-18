import { getFormatter, getTranslations } from "next-intl/server";
import {
  labelTargets,
  type CheckedResult,
  type Difference,
  type Target,
} from "@/lib/documents";
import { differenceLine } from "../documents/todo-list";
import { formatAmount } from "../documents/format-amount";
import { formatDay } from "../documents/format-day";
import { getUserNumberFormat } from "../documents/user-number-format";

/** What the panel on the new expense form prints; the strings are finished. */
export interface MatchView {
  kind: "same" | "similar";
  intro: string;
  items: {
    id: string;
    type: "expense" | "source";
    title: string;
    /** What differs from what was typed, one line per field. */
    lines: string[];
  }[];
  /** Matches beyond the ones listed. */
  more: number;
}

const SHOWN = 3;

/** The engine's `ours` is the stored document; the panel's "yours" is what was typed. */
const typedFirst = (d: Difference): Difference => ({
  field: d.field,
  ours: d.theirs,
  theirs: d.ours,
});

/**
 * The panel for a typed expense, or a receipt just read, that matches documents the user already has.
 * Targets of another organisation, or gone since the decision, are left out.
 */
export async function matchView(
  orgId: string,
  userId: string,
  decision: Extract<CheckedResult, { kind: "existing" }>["decision"],
  /** What was compared with the records: what the user typed, or a receipt just read. */
  compared: "typed" | "receipt" = "typed",
): Promise<MatchView> {
  const t = await getTranslations("expenses");
  const format = await getFormatter();
  const numberFormat = await getUserNumberFormat(userId);
  const fmt = {
    numberFormat,
    day: (iso: string | null) => formatDay(iso, format),
  };

  const review = decision.kind === "review" ? decision : null;
  const labels = await labelTargets(
    orgId,
    decision.kind === "review" ? decision.candidates : [decision.target],
  );
  const intro = !review
    ? "introSame"
    : review.reason === "values_differ" || review.reason === "source_differs"
      ? "introDiffers"
      : "introMay";
  const isTarget = (a: Target, label: { type: string; id: string }) =>
    "id" in a && a.type === label.type && a.id === label.id;

  return {
    kind: review ? "similar" : "same",
    intro: t(`match.${intro}`),
    items: labels.slice(0, SHOWN).map((label) => {
      // Without a list per candidate, the differences are those of the first.
      const found = review?.each?.find((e) => isTarget(e.target, label));
      const first = review?.candidates[0];
      const own =
        found?.differences ??
        (first && isTarget(first, label) ? review?.differences : undefined);
      const typed = (own ?? []).map(typedFirst);
      return {
        id: label.id,
        type: label.type,
        title: t("match.item", {
          number: label.number ?? "-",
          day: fmt.day(label.day) ?? "-",
          amount: label.amount
            ? formatAmount(label.amount, label.currency, numberFormat)
            : "-",
        }),
        lines: typed.map((d) =>
          differenceLine(
            t,
            d,
            typed,
            label.currency,
            fmt,
            compared === "receipt" ? "match.receiptDiff" : "match.diff",
          ),
        ),
      };
    }),
    more: Math.max(0, labels.length - SHOWN),
  };
}
