/**
 * The words of one language that decide what a quote says. Written in lower
 * case without accents; `word*` matches any ending, several words match in a
 * row.
 */
export type ProofWords = {
  /** Words that say money was handed over. A quote needs one. */
  paid: string[];
  /** Words that leave it open: a demand, a refusal, money back or a part. */
  open: string[];
  months: string[];
};
