import {
  KIND_RULES,
  KINDS,
  LINK_PAIRS,
  type Kind,
  type LinkType,
} from "@opentab/db/rules";

export { KINDS, LINK_PAIRS, type Kind, type LinkType };

/** One value of every kind's rule. */
const byKind = <T>(of: (kind: Kind) => T) =>
  Object.fromEntries(KINDS.map((k) => [k, of(k)])) as Record<Kind, T>;

export const DIRECTION = byKind((k) => KIND_RULES[k].direction);

export const SIGN: Record<Kind, 1 | -1 | 0> = {
  invoice: 1,
  credit_note: -1,
  debit_note: 1,
  proforma: 0,
  quote: 0,
  bill: 1,
  supplier_credit: -1,
};

// UNTDID 1001 document type codes; quote has none.
export const TYPE_CODE = byKind((k) => KIND_RULES[k].typeCode);

export const KIND_STATUSES = byKind((k) => KIND_RULES[k].statuses);

export const CREDIT_KINDS: readonly Kind[] = ["credit_note", "supplier_credit"];

export function canLink(type: LinkType, from: Kind, to: Kind): boolean {
  return LINK_PAIRS[type].some(([f, t]) => f === from && t === to);
}

/** Issued (sales) and booked (purchases): the one source of "issued or booked". */
export const RECORD_STATUSES: readonly string[] = ["issued", "booked"];

export const isRecordStatus = (status: string): boolean =>
  RECORD_STATUSES.includes(status);
