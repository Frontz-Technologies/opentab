import { getFormatter, getTranslations } from "next-intl/server";
import { labelTargets, type CheckedResult } from "@/lib/documents";
import { formatAmount } from "../documents/format-amount";
import { formatDay } from "../documents/format-day";
import { getUserNumberFormat } from "../documents/user-number-format";

/** What the panel on the new expense form prints; the strings are finished. */
export interface MatchView {
  kind: "same" | "similar";
  intro: string;
  items: { id: string; type: "expense" | "source"; title: string }[];
  /** Matches beyond the ones listed. */
  more: number;
}

const SHOWN = 3;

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

  return {
    kind: review ? "similar" : "same",
    intro: t(`match.${intro}`),
    items: labels.slice(0, SHOWN).map((label) => ({
      id: label.id,
      type: label.type,
      title: t("match.item", {
        number: label.number ?? "-",
        day: formatDay(label.day, format) ?? "-",
        amount: label.amount
          ? formatAmount(label.amount, label.currency, numberFormat)
          : "-",
      }),
    })),
    more: Math.max(0, labels.length - SHOWN),
  };
}
