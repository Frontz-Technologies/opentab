import { MydataInboundError } from "./errors";

export type MydataReadOperation = "RequestDocs" | "RequestTransmittedDocs";

export interface Continuation {
  nextPartitionKey: string;
  nextRowKey: string;
}

export interface RequestDocsQuery {
  /** Returns documents with a larger MARK. Decimal string, up to 2^63-1. */
  mark: string;
  /** Returns documents with a MARK less than or equal to this one. */
  maxMark?: string;
  /** Issue date range, `YYYY-MM-DD`; sent as `dd/MM/yyyy`. */
  dateFrom?: string;
  dateTo?: string;
  /** Document type, for example `2.1`. */
  invType?: string;
  /** 9-digit VAT number of the entity. */
  entityVatNumber?: string;
  continuation?: Continuation;
}

const MAX_MARK = BigInt("9223372036854775807");
const MAX_KEY_LENGTH = 1024;

function invalid(): never {
  throw new MydataInboundError("invalid_query");
}

function assertMark(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,19}$/.test(value)) invalid();
  if (BigInt(value) > MAX_MARK) invalid();
  return value;
}

function isRealDate(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** Checks a `YYYY-MM-DD` calendar date and returns its parts. */
function parseIsoDate(value: unknown): [string, string, string] {
  if (typeof value !== "string") invalid();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m || !isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))) invalid();
  return [m[1], m[2], m[3]];
}

/** `2025-01-31` becomes `31/01/2025`. Throws `invalid_query` for anything else. */
export function toMydataDate(iso: string): string {
  const [y, m, d] = parseIsoDate(iso);
  return `${d}/${m}/${y}`;
}

function assertContinuation(c: Continuation | undefined): Continuation | null {
  if (c === undefined) return null;
  const keys = [c.nextPartitionKey, c.nextRowKey];
  for (const key of keys) {
    if (typeof key !== "string") invalid();
    if (key.length < 1 || key.length > MAX_KEY_LENGTH) invalid();
    if (/[\u0000-\u001f\u007f]/.test(key)) invalid();
    // A lone surrogate cannot be percent-encoded (`encodeURIComponent` throws).
    if (!key.isWellFormed()) invalid();
  }
  return c;
}

/**
 * Validates a query and returns the query string (no leading `?`). Every
 * value is checked before any network call; continuation keys are sent
 * percent-encoded and otherwise unchanged.
 */
export function buildRequestQuery(query: RequestDocsQuery): string {
  const parts: string[] = [`mark=${assertMark(query.mark)}`];

  if (query.maxMark !== undefined) {
    parts.push(`maxMark=${assertMark(query.maxMark)}`);
  }
  if (query.entityVatNumber !== undefined) {
    if (!/^\d{9}$/.test(String(query.entityVatNumber))) invalid();
    parts.push(`entityVatNumber=${query.entityVatNumber}`);
  }
  if (query.invType !== undefined) {
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(String(query.invType))) invalid();
    parts.push(`invType=${query.invType}`);
  }
  if (query.dateFrom !== undefined) {
    parseIsoDate(query.dateFrom);
    parts.push(`dateFrom=${encodeURIComponent(toMydataDate(query.dateFrom))}`);
  }
  if (query.dateTo !== undefined) {
    parseIsoDate(query.dateTo);
    parts.push(`dateTo=${encodeURIComponent(toMydataDate(query.dateTo))}`);
  }
  if (
    query.dateFrom !== undefined &&
    query.dateTo !== undefined &&
    query.dateFrom > query.dateTo
  ) {
    invalid();
  }

  const continuation = assertContinuation(query.continuation);
  if (continuation) {
    parts.push(
      `nextPartitionKey=${encodeURIComponent(continuation.nextPartitionKey)}`,
      `nextRowKey=${encodeURIComponent(continuation.nextRowKey)}`,
    );
  }
  return parts.join("&");
}
