import type { ExceptionKind, ExceptionRow } from "./types";

/** Most rows shown per group on the To do tab. */
export const TODO_GROUP_LIMIT = 50;

/** Flag kinds with a heading and hint of their own. */
export type KnownFlagKind =
  | "amount_mismatch"
  | "source_review"
  | "possible_duplicate"
  | "suggested_match"
  | "payment_doubted"
  | "like_cancelled"
  | "number_conflict"
  | "cancelled_in_source";

export type GroupKey =
  Exclude<ExceptionKind, "open_flag"> | KnownFlagKind | "other_flag";

/**
 * Display order of the groups. A `Record` on purpose: adding an exception
 * kind or a known flag kind fails the type check until it is placed here.
 */
const GROUP_ORDER: Record<GroupKey, number> = {
  amount_mismatch: 0,
  source_review: 1,
  possible_duplicate: 2,
  suggested_match: 3,
  payment_doubted: 4,
  like_cancelled: 5,
  number_conflict: 6,
  cancelled_in_source: 7,
  other_flag: 8,
  unprocessed_source_record: 9,
  expense_missing_vat: 10,
  expense_missing_category: 11,
  expense_missing_receipt: 12,
  received_missing_pdf: 13,
  issued_missing_pdf: 14,
};

const isGroupKey = (key: string): key is GroupKey =>
  Object.hasOwn(GROUP_ORDER, key);

/**
 * The group of a row. Open flags are told apart by flag kind; anything
 * unknown, flag or row kind, lands in `other_flag` rather than vanishing.
 */
export function groupKey(
  row: Pick<ExceptionRow, "kind" | "flagKind">,
): GroupKey {
  const key = row.kind === "open_flag" ? (row.flagKind ?? "") : row.kind;
  return isGroupKey(key) && key !== "other_flag" ? key : "other_flag";
}

/** Rows in group display order; rows of one group keep their order. */
export function sortByGroup<T extends Pick<ExceptionRow, "kind" | "flagKind">>(
  rows: T[],
): T[] {
  return [...rows].sort(
    (a, b) => GROUP_ORDER[groupKey(a)] - GROUP_ORDER[groupKey(b)],
  );
}

export type ExceptionGroup<T> = {
  key: GroupKey;
  /** Rows in the group, before the cap. */
  total: number;
  /** The first `limit` rows. */
  rows: T[];
};

/** Groups rows in display order, keeping at most `limit` rows per group. */
export function groupExceptions<
  T extends Pick<ExceptionRow, "kind" | "flagKind">,
>(rows: T[], limit: number = TODO_GROUP_LIMIT): ExceptionGroup<T>[] {
  const byKey = new Map<GroupKey, T[]>();
  for (const row of rows) {
    const key = groupKey(row);
    const group = byKey.get(key);
    if (group) group.push(row);
    else byKey.set(key, [row]);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => GROUP_ORDER[a] - GROUP_ORDER[b])
    .map(([key, all]) => ({
      key,
      total: all.length,
      rows: all.slice(0, limit),
    }));
}
