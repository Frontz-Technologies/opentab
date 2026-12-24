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
  "all your receipts are in",
  "ολα τα εγγραφα ειναι",
  "ολα τα αποδεικτικα ειναι",
  "τιποτα δεν λειπει",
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
