import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * Accent- and case-insensitive matching for Greek and Latin text, with no db
 * extension or locale. One table feeds foldSearchText and foldSql.
 */
function buildPairs(): Array<readonly [string, string]> {
  const pairs: Array<readonly [string, string]> = [];
  // Greek capitals Α..Ω (U+03A2 is unassigned) to the lowercase letter.
  for (let code = 0x391; code <= 0x3a9; code += 1) {
    if (code !== 0x3a2) {
      pairs.push([
        String.fromCharCode(code),
        String.fromCharCode(code + 32),
      ] as const);
    }
  }
  const groups: Array<[string, string]> = [
    ["Άά", "α"],
    ["Έέ", "ε"],
    ["Ήή", "η"],
    ["ΊίΪϊΐ", "ι"],
    ["Όό", "ο"],
    ["ΎύΫϋΰ", "υ"],
    ["Ώώ", "ω"],
    ["ς", "σ"],
    ["àáâãäåÀÁÂÃÄÅ", "a"],
    ["çÇ", "c"],
    ["èéêëÈÉÊË", "e"],
    ["ìíîïÌÍÎÏ", "i"],
    ["ñÑ", "n"],
    ["òóôõöÒÓÔÕÖ", "o"],
    ["ùúûüÙÚÛÜ", "u"],
    ["ýÿÝ", "y"],
  ];
  for (const [chars, base] of groups) {
    for (const ch of chars) pairs.push([ch, base] as const);
  }
  return pairs;
}

export const FOLD_PAIRS = buildPairs();
export const FOLD_FROM = FOLD_PAIRS.map(([from]) => from).join("");
export const FOLD_TO = FOLD_PAIRS.map(([, to]) => to).join("");

const FOLD_MAP = new Map(FOLD_PAIRS);

/**
 * Applied before lower-casing, because lower-casing "İ" depends on the locale
 * and the table above is one character to one. The sharp s becomes "ss".
 */
const PRE_FROM = "İı";
const PRE_TO = "Ii";

function foldSharpS(text: string): string {
  return text.replaceAll("ß", "ss").replaceAll("ẞ", "ss");
}

export function foldSearchText(text: string): string {
  let out = "";
  const pre = [...foldSharpS(text.normalize("NFC"))]
    .map((ch) => PRE_TO[PRE_FROM.indexOf(ch)] ?? ch)
    .join("");
  for (const ch of pre.toLowerCase()) out += FOLD_MAP.get(ch) ?? ch;
  return out;
}

/**
 * Folds a column like the query text, NFC-normalised first, so decomposed
 * accents match. Tables are bound parameters, never raw SQL.
 */
export function foldSql(column: SQL | SQLWrapper): SQL {
  return sql`translate(lower(translate(replace(replace(normalize(${column}, NFC), 'ß', 'ss'), 'ẞ', 'ss'), ${PRE_FROM}, ${PRE_TO})), ${FOLD_FROM}, ${FOLD_TO})`;
}
