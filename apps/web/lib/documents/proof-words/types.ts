/**
 * The words of one language a proof quote may be made of. Written in lower case
 * without accents, several words matching in a row. A word that is in no list
 * makes the quote no proof, so only words that cannot turn a payment around
 * belong here.
 */
export type ProofWords = {
  /** Say by themselves that the money was handed over. */
  paid: string[];
  /** "Date paid": says so, with its date. */
  datePaid: string[];
  /** A card terminal's line: a generic card way, and the mark of a terminal. */
  cardPayment: string[];
  /** A phone wallet, which may stand beside a card or its scheme. */
  wallet: string[];
  /** Says so only when no way of paying follows: with one it is a term. */
  paidAlone: string[];
  /** A way of paying: proof only with its amount. */
  method: string[];
  /** The cash or sum handed over, which may repeat the way of paying. */
  given: string[];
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
  /** Net sums and taxes of a till: their amounts say nothing about payment. */
  ignored: string[];
  /** An approved transaction: with one amount it is a card slip. */
  slip: string[];
  /** Approved: with an approval code it is a card slip. */
  approved: string[];
  /** Introduce an approval code. */
  authCode: string[];
  /** Introduce any other reference number. */
  reference: string[];
  /** The response of a card terminal; only 00 may follow. */
  response: string[];
  /** What stands before the last four digits of a card. */
  ending: string[];
  /** Only a card terminal prints these: with an approval, a card slip. */
  terminal: string[];
  /** Names a bill, which is no card slip. */
  invoice: string[];
  /** A heading that stands only before a way of paying. */
  heading: string[];
  /** Courtesy and till words that say nothing about the money. */
  neutral: string[];
  /** Stands only before a date. */
  onDate: string[];
  /** Stands only before a way of paying. */
  withMethod: string[];
  /** The twelve months, each with its short forms. */
  months: string[];
};
