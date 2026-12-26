import type { SaleDetail } from "./sale-load";

type Copy = SaleDetail["submissions"][number];

/** The attempt that says what the tax authority holds, and the word for it. */
export function copyOf(sale: SaleDetail): {
  copy: Copy | undefined;
  word: string | null;
} {
  const mine = sale.submissions.filter((s) => s.integration === "mydata");
  const copy = mine.find((s) => s.current) ?? mine[0];
  if (!copy) {
    // Pending means a send job waits; a send that wrote no row (nothing connected) is not waiting.
    return { copy, word: sale.sendWaiting ? "pending" : null };
  }
  const settled = copy.status === "confirmed" || copy.status === "stated";
  return { copy, word: copy.unclear && !settled ? "unclear" : copy.status };
}
