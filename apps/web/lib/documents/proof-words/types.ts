/**
 * The words of one language a proof quote may be made of. Written in lower case
 * without accents, several words matching in a row. A word that is in no list
 * makes the quote no proof, so only words that cannot turn a payment around
 * belong here.
 */
export type ProofWords = {
  /** Say by themselves that the money was handed over. */
  paid: string[];
  /** A way of paying: proof only with its amount. */
  method: string[];
  /** A card scheme: one payment names only one. */
  brand: string[];
  /** The generic word for a card, which may stand beside a scheme. */
  card: string[];
  /** Money handed back from what was given. */
  change: string[];
  total: string[];
  /** The sum to pay: settled only by a payment of exactly that. */
  due: string[];
  /** What is still open: settled only when it is zero. */
  open: string[];
  /** Marks of a card approval or a reference; a number may follow. */
  approval: string[];
  /** What stands before the last digits of a card. */
  ending: string[];
  /** Courtesy and till words that say nothing about the money. */
  neutral: string[];
  /** Stands only before a date. */
  onDate: string[];
  /** Stands only before a way of paying. */
  withMethod: string[];
  months: string[];
};
