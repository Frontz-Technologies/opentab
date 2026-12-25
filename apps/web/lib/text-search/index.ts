/**
 * Accent- and case-insensitive text matching for Greek and Latin text.
 *
 * @example
 *   import { foldSql, foldSearchText, escapeLike } from "@/lib/text-search";
 *
 *   const word = foldSearchText("ΠΑΠΑΔΟΠΟΥΛΟΣ");
 *   sql`${foldSql(contacts.displayName)} LIKE ${`%${escapeLike(word)}%`} ESCAPE '!'`;
 */
export { escapeLike } from "./escape-like";
export { foldSearchText, foldSql } from "./search-fold";
