import type { Difference, DocumentIdentity } from "./reconcile-types";

/** Empty text means "not stated" in a stored identity. */
function orNull(value: string): string | null {
  return value.trim() === "" ? null : value;
}

const differsBy = (a: string, b: string, tolerance: number) =>
  Math.abs(Number(a) - Number(b)) >= tolerance;

/**
 * Compares the document already in OpenTab (`ours`) with the arriving one
 * (`theirs`). One entry per field that differs, in the order amount, vat,
 * currency, date, number, party. A field one side does not state is not a
 * difference, except the date, number and party, which are shown as missing.
 */
export function diffIdentities(
  ours: DocumentIdentity,
  theirs: DocumentIdentity,
): Difference[] {
  const out: Difference[] = [];
  if (
    ours.amount !== null &&
    theirs.amount !== null &&
    differsBy(ours.amount, theirs.amount, 0.005)
  ) {
    out.push({ field: "amount", ours: ours.amount, theirs: theirs.amount });
  }
  if (
    ours.bookedVat !== null &&
    theirs.bookedVat !== null &&
    differsBy(ours.bookedVat, theirs.bookedVat, 0.015)
  ) {
    out.push({ field: "vat", ours: ours.bookedVat, theirs: theirs.bookedVat });
  }
  if (
    ours.currency !== null &&
    theirs.currency !== null &&
    ours.currency !== theirs.currency
  ) {
    out.push({
      field: "currency",
      ours: ours.currency,
      theirs: theirs.currency,
    });
  }
  if (ours.issueDate !== theirs.issueDate) {
    out.push({ field: "date", ours: ours.issueDate, theirs: theirs.issueDate });
  }
  if (ours.number !== theirs.number) {
    out.push({
      field: "number",
      ours: orNull(ours.numberText ?? ours.number),
      theirs: orNull(theirs.numberText ?? theirs.number),
    });
  }
  // Tax IDs tell parties apart; names only when neither side has a tax ID.
  const byName = ours.partyTaxId === "" && theirs.partyTaxId === "";
  const [a, b] = byName
    ? [ours.partyName.trim(), theirs.partyName.trim()]
    : [ours.partyTaxId, theirs.partyTaxId];
  if (byName ? a.toLowerCase() !== b.toLowerCase() : a !== b) {
    out.push({ field: "party", ours: orNull(a), theirs: orNull(b) });
  }
  return out;
}

/** Only the values a person can settle: amount, VAT and currency. */
export const valueDifferences = (differences: Difference[]): Difference[] =>
  differences.filter(
    (d) => d.field === "amount" || d.field === "vat" || d.field === "currency",
  );
