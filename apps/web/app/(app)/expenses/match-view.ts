import { getFormatter, getTranslations } from "next-intl/server";
import {
  labelTargets,
  type CheckedResult,
  type Difference,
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
    lines: string[];
  }[];
  /** Matches beyond the ones listed. */
  more: number;
}

const SHOWN = 3;

/** The engine's `ours` is the stored document; on the panel "yours" is what was typed. */
const swap = (d: Difference): Difference => ({
  ours: d.theirs,
  theirs: d.ours,
  field: d.field,
});

/**
 * The panel for a typed expense that matches documents the user already has.
 * Targets of another organisation, or gone since the decision, are left out.
 */
export async function matchView(
  orgId: string,
  userId: string,
  decision: Extract<CheckedResult, { kind: "existing" }>["decision"],
): Promise<MatchView> {
  const t = await getTranslations("expenses");
  const format = await getFormatter();
  const numberFormat = await getUserNumberFormat(userId);
  const fmt = {
    numberFormat,
    day: (iso: string | null) => formatDay(iso, format),
  };

  const review = decision.kind === "review" ? decision : null;
  const targets =
    decision.kind === "review" ? decision.candidates : [decision.target];
  const labels = await labelTargets(orgId, targets);
  const intro = !review
    ? "introSame"
    : review.reason === "values_differ" || review.reason === "source_differs"
      ? "introDiffers"
      : "introMay";

  return {
    kind: review ? "similar" : "same",
    intro: t(`match.${intro}`),
    items: labels.slice(0, SHOWN).map((label) => {
      const own =
        review?.each?.find(
          (e) =>
            e.target.type === label.type &&
            "id" in e.target &&
            e.target.id === label.id,
        )?.differences ??
        review?.differences ??
        [];
      const all = own.map(swap);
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
        lines: all.map((d) =>
          differenceLine(t, d, all, label.currency, fmt, "match.diff"),
        ),
      };
    }),
    more: Math.max(0, labels.length - SHOWN),
  };
}
