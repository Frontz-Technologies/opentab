import { bookedVatAgrees } from "./booked-vat";
import { daysApart, withinDays } from "./date-window";
import { diffIdentities, valueDifferences } from "./differences";
import { normalizeSupplierName } from "./normalize-number";
import type {
  Candidate,
  Decision,
  Difference,
  DocumentIdentity,
  ReviewReason,
  Target,
} from "./reconcile-types";

/** The window for a copy of one document that arrives another way. */
export const DUPLICATE_DAYS = 7;
/** A supplier restarts its numbers each year, so a number only matches nearby. */
export const WINDOW_DAYS = 90;

export interface DecideInput {
  /** Stored records with the same UID or MARK already linked to a booked transaction. target = that transaction; identity = the sibling record's. */
  booked: Candidate[];
  /** Existing documents of the same direction and doc type (expenses, waiting source records, pending items). */
  pool: Candidate[];
  /** Expense ids that may still receive the missing VAT of the arriving document: their VAT counts as agreeing. */
  fillable?: ReadonlySet<string>;
}

interface Ctx {
  id: DocumentIdentity;
  fillable?: ReadonlySet<string>;
}

const targetKey = (t: Target) =>
  t.type === "pending" ? `pending:${t.index}` : `${t.type}:${t.id}`;

const sameTarget = (a: Target, b: Target) => targetKey(a) === targetKey(b);

/** Only documents of the same direction and doc type are ever compared. */
const sameDoc = (id: DocumentIdentity, c: Candidate) =>
  c.identity.direction === id.direction && c.identity.docType === id.docType;

function distinctTargets(candidates: Candidate[]): Target[] {
  const out: Target[] = [];
  for (const c of candidates) {
    if (!out.some((t) => sameTarget(t, c.target))) out.push(c.target);
  }
  return out;
}

type Review = Extract<Decision, { kind: "review" }>;

const review = (
  reason: ReviewReason,
  candidates: Target[],
  differences: Difference[],
): Review => ({ kind: "review", reason, candidates, differences });

/** Several documents fit: one review that also says what differs on each. */
const severalOf = (
  found: Candidate[],
  differencesOf: (c: Candidate) => Difference[],
): Review => {
  const targets = distinctTargets(found);
  return {
    ...review("several", targets, []),
    each: targets.map((target) => ({
      target,
      differences: differencesOf(
        found.find((c) => sameTarget(c.target, target))!,
      ),
    })),
  };
};

/** The tax ID is stated and the candidate has the same one. */
const taxEqual = (ctx: Ctx, c: Candidate) =>
  ctx.id.partyTaxId !== "" && c.identity.partyTaxId === ctx.id.partyTaxId;

const amountAgrees = (ctx: Ctx, c: Candidate) =>
  ctx.id.amount === null ||
  (c.identity.amount !== null &&
    (c.identity.amount === ctx.id.amount ||
      c.identity.amount === (ctx.id.amountAfterWithholding ?? null)));

const currencyAgrees = (ctx: Ctx, c: Candidate) =>
  !ctx.id.currency || c.identity.currency === ctx.id.currency;

const vatAgrees = (ctx: Ctx, c: Candidate) =>
  c.identity.bookedVat === null ||
  (c.target.type === "expense" && !!ctx.fillable?.has(c.target.id)) ||
  bookedVatAgrees(
    { bookedVat: ctx.id.bookedVat },
    { taxAmount: c.identity.bookedVat },
  );

const valuesAgree = (ctx: Ctx, c: Candidate) =>
  amountAgrees(ctx, c) && currencyAgrees(ctx, c) && vatAgrees(ctx, c);

/** Both dates stated and at most `days` apart. */
const close = (ctx: Ctx, c: Candidate, days: number) =>
  ctx.id.issueDate !== null &&
  c.identity.issueDate !== null &&
  withinDays(c.identity.issueDate, ctx.id.issueDate, days);

/** `a` carries a series and its bare number is exactly `b`'s number. */
const bareIs = (a: DocumentIdentity, b: DocumentIdentity) =>
  !!a.bareNumber && a.number !== b.number && a.bareNumber === b.number;

/**
 * True when one number is the other with a series prefix: "12" against
 * "TPY12" is the same document, "112" is not. A stored bare number settles
 * it exactly, also when the series ends in a digit ("TDA1" and "15").
 */
function isSeriesOf(a: DocumentIdentity, b: DocumentIdentity): boolean {
  if (bareIs(a, b) || bareIs(b, a)) return true;
  const [x, y] = [a.number, b.number];
  if (x === "" || y === "" || x === y) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!/^\d+$/.test(short) || !long.endsWith(short)) return false;
  const before = long[long.length - short.length - 1];
  return before !== undefined && !/\d/.test(before);
}

/** Review of the candidates a rule found, with the differences of the first. */
const reviewOf = (
  reason: ReviewReason,
  found: Candidate[],
  id: DocumentIdentity,
) =>
  review(
    reason,
    found.map((c) => c.target),
    diffIdentities(found[0].identity, id),
  );

/**
 * The sibling nearest the arriving record: fewest value differences, then the
 * smallest amount delta, then the first in the list (the oldest).
 */
function closestHit(
  hits: Candidate[],
  id: DocumentIdentity,
  diffsOf: (c: Candidate) => Difference[],
): Candidate {
  const delta = (c: Candidate) =>
    c.identity.amount !== null && id.amount !== null
      ? Math.abs(Number(c.identity.amount) - Number(id.amount))
      : Number.POSITIVE_INFINITY;
  return hits.reduce((best, c) => {
    const byCount = diffsOf(c).length - diffsOf(best).length;
    return byCount < 0 || (byCount === 0 && delta(c) < delta(best)) ? c : best;
  });
}

/** Tier 1: the same UID or MARK is already booked. */
function bySourceId(
  id: DocumentIdentity,
  booked: Candidate[],
): Decision | null {
  const uidHits = id.sourceUid
    ? booked.filter((c) => c.identity.sourceUid === id.sourceUid)
    : [];
  const markHits = id.sourceMark
    ? booked.filter((c) => c.identity.sourceMark === id.sourceMark)
    : [];
  const hits = uidHits.length > 0 ? uidHits : markHits;
  if (hits.length === 0) return null;
  const via = uidHits.length > 0 ? "uid" : "mark";
  const diffsOf = (c: Candidate) =>
    valueDifferences(diffIdentities(c.identity, id));
  const equal = distinctTargets(hits.filter((c) => diffsOf(c).length === 0));
  if (equal.length === 1) return { kind: "link", target: equal[0], via };
  if (equal.length > 1) {
    return severalOf(
      hits.filter((c) => equal.some((t) => sameTarget(t, c.target))),
      () => [],
    );
  }
  const closest = closestHit(hits, id, diffsOf);
  // A cancelled sibling is the reason, whatever else differs.
  return review(
    closest.identity.cancelled ? "cancelled" : "source_differs",
    [closest.target],
    diffsOf(closest),
  );
}

/** Tier 2: the same number from the same supplier. */
function byNumber(ctx: Ctx, pool: Candidate[]): Decision | null {
  const { id } = ctx;
  if (id.number === "") return null;
  const sameNumber = pool.filter(
    (c) => c.identity.number === id.number && taxEqual(ctx, c),
  );
  if (sameNumber.length === 0) return null;
  // Without a date nothing tells a re-send from next year's invoice.
  if (id.issueDate === null) {
    const agrees = sameNumber.some((c) => valuesAgree(ctx, c));
    return reviewOf(agrees ? "no_date" : "values_differ", sameNumber, id);
  }
  const issued = id.issueDate;
  const inWindow = sameNumber.filter(
    (c) =>
      c.identity.issueDate === null ||
      withinDays(c.identity.issueDate, issued, WINDOW_DAYS),
  );
  if (inWindow.length === 0) return null;
  // Of several documents with this number only one may agree on every value.
  const exact = inWindow.filter((c) => valuesAgree(ctx, c));
  if (exact.length === 1) {
    return { kind: "link", target: exact[0].target, via: "number_amount" };
  }
  if (exact.length > 1 || inWindow.length > 1) {
    return severalOf(inWindow, (c) => diffIdentities(c.identity, id));
  }
  return reviewOf("values_differ", inWindow, id);
}

/** Tiers 3 and 4: a series, or a tax ID (a number missing on one side is `suggestionFor`'s). */
function byNearMiss(ctx: Ctx, pool: Candidate[]): Decision | null {
  const { id } = ctx;
  const series = pool.filter(
    (c) =>
      taxEqual(ctx, c) &&
      isSeriesOf(id, c.identity) &&
      id.amount !== null &&
      c.identity.amount === id.amount &&
      currencyAgrees(ctx, c) &&
      close(ctx, c, WINDOW_DAYS),
  );
  if (series.length > 0) return reviewOf("series", series, id);
  if (id.amount === null || id.issueDate === null) return null;
  const noTaxId =
    id.number === ""
      ? []
      : pool.filter(
          (c) =>
            (id.partyTaxId === "" || c.identity.partyTaxId === "") &&
            c.identity.number === id.number &&
            c.identity.amount === id.amount &&
            currencyAgrees(ctx, c) &&
            close(ctx, c, DUPLICATE_DAYS),
        );
  if (noTaxId.length > 0) return reviewOf("no_tax_id", noTaxId, id);
  // A number missing on one side is a suggestion (`suggestionFor`), not a review.
  return null;
}

/** The tax ID, amount and currency agree within a week and one side has no number. */
function numberMissing(ctx: Ctx, pool: Candidate[]): Decision | null {
  const { id } = ctx;
  if (id.amount === null || id.issueDate === null) return null;
  const found = pool.filter(
    (c) =>
      taxEqual(ctx, c) &&
      (id.number === "" || c.identity.number === "") &&
      amountAgrees(ctx, c) &&
      currencyAgrees(ctx, c) &&
      close(ctx, c, DUPLICATE_DAYS),
  );
  return found.length > 0 ? reviewOf("number_missing", found, id) : null;
}

/**
 * The nearest expense of the same supplier within a week, when a number is
 * missing. In one currency the amounts must agree; across currencies they
 * cannot be compared, so the suggestion stays.
 */
function suggestionFor(ctx: Ctx, pool: Candidate[]): string | null {
  const { id } = ctx;
  if (id.issueDate === null) return null;
  const name = normalizeSupplierName(id.partyName);
  let winner: string | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const c of pool) {
    if (c.target.type !== "expense" || c.identity.issueDate === null) continue;
    const sameSupplier =
      taxEqual(ctx, c) ||
      (name !== "" && name === normalizeSupplierName(c.identity.partyName));
    // Two different numbers are two documents.
    if (!sameSupplier || !(id.number === "" || c.identity.number === "")) {
      continue;
    }
    if (!close(ctx, c, DUPLICATE_DAYS)) continue;
    if (currencyAgrees(ctx, c) && !amountAgrees(ctx, c)) continue;
    const apart = daysApart(c.identity.issueDate, id.issueDate);
    if (apart < best) {
      best = apart;
      winner = c.target.id;
    }
  }
  return winner;
}

function decideInner(id: DocumentIdentity, input: DecideInput): Decision {
  const ctx: Ctx = { id, fillable: input.fillable };
  const pool = input.pool.filter((c) => sameDoc(id, c));
  const found =
    bySourceId(
      id,
      input.booked.filter((c) => sameDoc(id, c)),
    ) ??
    byNumber(ctx, pool) ??
    byNearMiss(ctx, pool);
  if (found) return found;
  const expenseId = suggestionFor(ctx, pool);
  return expenseId
    ? { kind: "new", suggestion: { expenseId } }
    : { kind: "new" };
}

/**
 * Review of one sale document that does not take the record: that it is
 * cancelled (the reason whatever else differs), or what differs.
 */
export function reviewValues(found: Candidate[], id: DocumentIdentity): Review {
  const differences = diffIdentities(found[0].identity, id);
  const cancelled = !!found[0].identity.cancelled;
  return review(
    cancelled ? "cancelled" : "values_differ",
    found.map((c) => c.target),
    differences,
  );
}

/** `number` is the record's number, or the record's number without its series. */
const isSaleNumber = (id: DocumentIdentity, number: string) =>
  number !== "" &&
  (number === id.number || (!!id.bareNumber && number === id.bareNumber));

/**
 * An existing invoice or credit note (`ours`) is the arriving sale (`theirs`):
 * same number, same client tax ID (two empty ones are equal), an amount before
 * or after withholding, the same currency, a VAT it books, and not cancelled.
 */
export function saleAgrees(
  ours: DocumentIdentity,
  theirs: DocumentIdentity,
): boolean {
  return (
    isSaleNumber(theirs, ours.number) &&
    ours.partyTaxId === theirs.partyTaxId &&
    theirs.amount !== null &&
    (ours.amount === theirs.amount ||
      ours.amount === (theirs.amountAfterWithholding ?? null)) &&
    (!theirs.currency || ours.currency === theirs.currency) &&
    bookedVatAgrees(
      { bookedVat: theirs.bookedVat },
      { taxAmount: ours.bookedVat ?? "0" },
    ) &&
    !ours.cancelled
  );
}

/**
 * Sales keep today's number rule: a live document that agrees on every value
 * links whatever the date or the client; any other document with this number
 * goes to a person.
 */
function bySaleNumber(
  id: DocumentIdentity,
  pool: Candidate[],
): Decision | null {
  const named = pool.filter((c) => isSaleNumber(id, c.identity.number));
  // A cancelled document only counts when no live one carries the number.
  const live = named.filter((c) => !c.identity.cancelled);
  const same = live.length > 0 ? live : named;
  if (same.length === 0) return null;
  const exact = same.filter((c) => saleAgrees(c.identity, id));
  if (exact.length === 1) {
    return { kind: "link", target: exact[0].target, via: "number_amount" };
  }
  if (same.length > 1) {
    return severalOf(same, (c) => diffIdentities(c.identity, id));
  }
  return reviewValues(same, id);
}

function decideSale(id: DocumentIdentity, input: DecideInput): Decision {
  const pool = input.pool.filter((c) => sameDoc(id, c));
  return (
    bySourceId(
      id,
      input.booked.filter((c) => sameDoc(id, c)),
    ) ??
    bySaleNumber(id, pool) ??
    numberMissing({ id }, pool) ?? { kind: "new" }
  );
}

/**
 * Decides what to do with an arriving document: link it to an existing one,
 * send it to a person with the candidates and the differences, or file it as
 * new (with a suggested expense when one is obvious). Pure: no I/O. A
 * document that needs a person, on either side, never links.
 */
export function decide(id: DocumentIdentity, input: DecideInput): Decision {
  const result =
    id.direction === "sale" ? decideSale(id, input) : decideInner(id, input);
  if (result.kind !== "link") return result;
  const known = [...input.pool, ...input.booked].filter((c) =>
    sameTarget(c.target, result.target),
  );
  // A cancelled invoice or credit note never takes a record, by any tier.
  if (known.some((c) => c.identity.cancelled)) {
    return review("cancelled", [result.target], []);
  }
  const needsPerson = known.some((c) => c.identity.reviewReason);
  return id.reviewReason || needsPerson
    ? review("needs_person", [result.target], [])
    : result;
}
