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

export function unitCodeFor(word: string | null): UnitCode | null {
  if (word === null || word === "") return null;
  if (!Object.hasOwn(UNIT_LOOKUP, word)) throw new Error("unknown unit");
  return UNIT_LOOKUP[word];
}

// Goods/service split for myDATA: hour, day and service units are services.
export function isServiceUnit(code: UnitCode | null): boolean {
  return code === "HUR" || code === "DAY" || code === "E48";
}
