import { Money } from "./money";
import { InvalidContentError } from "./errors";
import type { ContentInput, LineContent, TaxContent } from "./content";
import type { DocumentTaxInput } from "./totals";

type SentTax = TaxContent & { amount?: string; baseAmount?: string };
type SentLine = Omit<LineContent, "quantity"> &
  Pick<LineContent, "quantity" | "unitPrice"> & {
    netAmount?: string;
    taxes: SentTax[];
  };

const stated = (value: string | undefined): string => {
  if (value === undefined) {
    throw new InvalidContentError(
      "recorded_amounts",
      "Lines of a recorded document carry their stated amounts, as get returns them",
    );
  }
  return value;
};

/**
 * Lines as a caller sends them, also as `get` returned them. A recorded
 * document keeps the amounts it states (all must be there); a computed one
 * ignores the amounts it computes itself, and a fixed tax without a rate
 * (stamp duty, a fee) goes back to a document tax, summed per type and category.
 */
export function contentOf<M extends ContentInput["mode"]>(
  mode: M,
  lines: SentLine[],
): Extract<ContentInput, { mode: M }>;
export function contentOf(
  mode: ContentInput["mode"],
  lines: SentLine[],
): ContentInput {
  if (mode === "recorded") {
    return {
      mode,
      lines: lines.map((l) => ({
        ...l,
        netAmount: stated(l.netAmount),
        taxes: l.taxes.map((t) => ({
          ...t,
          baseAmount: stated(t.baseAmount),
          amount: stated(t.amount),
        })),
      })),
    };
  }
  const fixed = new Map<string, DocumentTaxInput>();
  const kept = lines.map(({ netAmount: _net, ...l }) => ({
    ...l,
    taxes: l.taxes.flatMap(
      ({ amount, baseAmount: _base, ...t }): TaxContent[] => {
        if (t.rate !== null || t.taxType === "vat") return [t];
        const key = `${t.taxType}|${t.categoryCode}`;
        const sum = fixed.get(key);
        fixed.set(key, {
          taxType: t.taxType as DocumentTaxInput["taxType"],
          categoryCode: t.categoryCode,
          amount: new Money(sum?.amount ?? 0).plus(stated(amount)).toFixed(2),
        });
        return [];
      },
    ),
  }));
  return { mode, lines: kept, documentTaxes: [...fixed.values()] };
}
