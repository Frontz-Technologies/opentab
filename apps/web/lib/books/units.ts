export const UNIT_CODES = [
  "C62",
  "HUR",
  "DAY",
  "E48",
  "MON",
  "KGM",
  "LTR",
  "MTR",
  "KMT",
  "MTK",
] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

const UNIT_LOOKUP: Record<string, UnitCode> = {
  item: "C62",
  unit: "C62",
  hour: "HUR",
  day: "DAY",
  service: "E48",
  kg: "KGM",
};

/** The word a printed document shows for a unit code. */
const UNIT_WORDS: Record<UnitCode, string> = {
  C62: "unit",
  HUR: "hour",
  DAY: "day",
  E48: "service",
  MON: "month",
  KGM: "kg",
  LTR: "l",
  MTR: "m",
  KMT: "km",
  MTK: "m²",
};

export const unitWord = (code: string | null): string | null =>
  code === null ? null : (UNIT_WORDS[code as UnitCode] ?? code);

export function unitCodeFor(word: string | null): UnitCode | null {
  if (word === null || word === "") return null;
  if (!Object.hasOwn(UNIT_LOOKUP, word)) throw new Error("unknown unit");
  return UNIT_LOOKUP[word];
}

// Goods/service split: hour, day and service units are services.
export function isServiceUnit(code: UnitCode | null): boolean {
  return code === "HUR" || code === "DAY" || code === "E48";
}
