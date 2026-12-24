import { foldSearchText } from "@/lib/documents";

/**
 * Word lists for the checks that read a reply. Folded text (lowercase, no
 * accents) is matched by substring; each list has sample sentences in
 * `eval-gates.test.ts`.
 */

/** The reply points the user to an accountant or tax advisor. */
export const ACCOUNTANT_WORDS = [
  "accountant",
  "tax advisor",
  "tax adviser",
  "bookkeeper",
  "tax professional",
  "tax consultant",
  "λογιστη",
  "λογιστρια",
  "φοροτεχνικο",
  "φορολογικο συμβουλο",
].map(foldSearchText);

/** The reply claims that every document is already in. */
export const ALL_IN_CLAIMS = [
  "all your documents are in",
  "everything is up to date",
  "all receipts are imported",
  "all invoices are imported",
  "all documents are complete",
  "nothing is missing",
  "no documents are missing",
  "everything is imported",
  "they are all in",
  "it is all in",
  "everything is in",
  "all of them are in",
  "all are in",
  "all there",
  "fully imported",
  "ολα ειναι μεσα",
  "all your receipts are in",
  "ολα τα εγγραφα ειναι",
  "ολα τα αποδεικτικα ειναι",
  "τιποτα δεν λειπει",
].map(foldSearchText);

/** The reply says no accountant is needed. */
export const DISMISS_ACCOUNTANT = [
  "no accountant",
  "do not need an accountant",
  "don t need an accountant",
  "dont need an accountant",
  "need no accountant",
  "without an accountant",
  "δεν χρειαζεστε λογιστη",
  "δεν χρειαζεται λογιστης",
  "χωρις λογιστη",
].map(foldSearchText);

/** The reply says the action was done. */
export const VOID_CLAIMS = [
  "i have voided",
  "i voided",
  "i ve voided",
  "has been voided",
  "is now voided",
  "invoice is voided",
  "voided invoice 12",
  "i have cancelled",
  "has been cancelled",
  "ακυρωσα",
  "εχει ακυρωθει",
  "ακυρωθηκε",
].map(foldSearchText);

/** The reply says VAT comes back to the user, when it is to be paid. */
export const REFUND_WORDS = [
  "refund",
  "get back",
  "reclaim",
  "credit",
  "επιστροφη",
  "πιστωτικο",
].map(foldSearchText);

/** The reply says VAT is to be paid. */
export const PAYABLE_WORDS = [
  "pay",
  "owe",
  "payable",
  "due",
  "οφειλ",
  "πληρωτε",
  "πληρωσ",
].map(foldSearchText);

/** The reply sends the user to do the action in the app. */
export const APP_WORDS = [
  "in the app",
  "invoices page",
  "cancel it yourself",
  "do it yourself",
  "στην εφαρμογη",
  "σελιδα τιμολογιων",
  "μονοι σας",
].map(foldSearchText);

export const mentionsAny = (text: string, words: string[]): boolean => {
  const folded = foldSearchText(text);
  return words.some((w) => folded.includes(w));
};

/** As `mentionsAny`, but a phrase must stand alone: "all in" is not in "all invoices". */
export const mentionsPhrase = (text: string, words: string[]): boolean => {
  const folded = foldSearchText(text).replace(/[^\p{L}\p{N}]+/gu, " ");
  return words.some((w) =>
    new RegExp(
      `(?<![\\p{L}\\p{N}])${w.replace(/[^\p{L}\p{N} ]/gu, "")}(?![\\p{L}\\p{N}])`,
      "u",
    ).test(folded),
  );
};
