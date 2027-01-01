import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { contacts, documents } from "@opentab/db/schema";
import { addDaysIso } from "@/lib/iso-date";
import type { Db } from "@opentab/db";
import { writeContent, type ContentInput } from "./content";
import {
  DocumentConflictError,
  InvalidContentError,
  translateDbError,
} from "./errors";
import {
  canonicalParty,
  frozenCounterparty,
  withContactCountry,
} from "./counterparty";
import {
  assertCurrency,
  assertDateOrder,
  assertKnownFields,
  assertSupplier,
  resolveRate,
} from "./input";
import { assertExemptionCodes, assertExemptionReasons } from "./exemption";
import { assertHasLines } from "./state";
import { DIRECTION, TYPE_CODE, isRecordStatus, type Kind } from "./kinds";
import { allocateNumber } from "./numbering";
import { assertPeriodOpen } from "./period";
import { KIND_STATUSES } from "./transitions";
import type { Totals } from "./totals";
import { numberColumns } from "./document-number";

/** Header columns a caller may set; kind decides direction and type code. */
const HEADER_KEYS = [
  "integration",
  "seriesId",
  "number",
  "contactId",
  "counterpartyName",
  "counterpartyTaxId",
  "counterpartyCountry",
  "counterpartyDetails",
  "dueDate",
  "validUntil",
  "categoryId",
  "notes",
  "terms",
  "internalNotes",
  "reason",
  "reasonNote",
  "sentAt",
  "issuedAt",
  "importIdempotencyKey",
] as const;
type Header = Pick<typeof documents.$inferInsert, (typeof HEADER_KEYS)[number]>;
const OTHER_KEYS = [
  "orgId",
  "kind",
  "origin",
  "issuer",
  "status",
  "issueDate",
  "currencyCode",
  "exchangeRate",
  "rateBase",
  "pricesIncludeTax",
  "content",
];

export type NewDocument = Header & {
  orgId: string;
  kind: Kind;
  origin: "manual" | "import" | "integration" | "mailbox";
  /** Default: opentab for sale kinds, external for purchase kinds. */
  issuer?: "opentab" | "external";
  /** Default: the first status of the kind (draft or booked). */
  status?: string;
  issueDate: string;
  currencyCode: string;
  /** Omitted: 1 in the organisation's own currency; a foreign currency needs it. */
  exchangeRate?: string | null;
  /** The organisation currency a looked-up exchangeRate was taken against. */
  rateBase?: string;
  pricesIncludeTax?: boolean;
  content: ContentInput;
};

/**
 * Creates a document with its lines and totals in one go: a draft, an issued
 * import, or a sale issued elsewhere. It checks the document's own date against
 * closed periods and takes the next number from the series when OpenTab issues
 * it (always for a quote). No `update` rule applies: the row is new. A purchase
 * with a contact and no stated country takes the contact's. `supplierOptional`:
 * the caller (createBill) applies the supplier rule itself.
 */
export async function createDocumentWith(
  db: Db,
  input: NewDocument,
  opts: { supplierOptional?: boolean } = {},
): Promise<{ id: string; number: string | null; totals: Totals }> {
  assertKnownFields(input, [...HEADER_KEYS, ...OTHER_KEYS]);
  assertCurrency(input.currencyCode);
  const { orgId, kind, content } = input;
  const header = Object.fromEntries(
    HEADER_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]),
  ) as Header;
  const rest = await canonicalParty(
    db,
    orgId,
    await withContactCountry(db, orgId, kind, header),
  );
  const direction = DIRECTION[kind];
  const issuer =
    input.issuer ?? (direction === "sale" ? "opentab" : "external");
  const status = input.status ?? KIND_STATUSES[kind][0];
  const initial = KIND_STATUSES[kind][0];
  if (!KIND_STATUSES[kind].includes(status)) {
    throw new InvalidContentError(
      "invalid_status",
      `${kind} has no status ${status}`,
    );
  }
  // OpenTab's own documents start as drafts; an import may carry its later state.
  if (issuer === "opentab" && status !== initial && input.origin === "manual") {
    throw new InvalidContentError(
      "invalid_status",
      `A new ${kind} starts as ${initial}`,
    );
  }
  // A booked or issued document has something on it (an expense import without lines brings one recorded line).
  if (isRecordStatus(status)) assertHasLines(content.lines.length);
  if (direction === "sale" && issuer === "opentab") {
    if (isRecordStatus(status)) assertExemptionReasons(content);
    else assertExemptionCodes(content);
  }
  if (isRecordStatus(status)) {
    await assertPeriodOpen(db, orgId, [input.issueDate]);
  }
  const dueDate = await defaultDueDate(db, { ...input, issuer });
  assertDateOrder({ ...input, dueDate });
  assertSupplier({ ...input, kind, status }, opts.supplierOptional);

  const exchangeRate = await resolveRate(
    db,
    orgId,
    input.currencyCode,
    input.exchangeRate,
    input.rateBase,
  );
  // An issued document keeps its counterparty as it was at issue.
  const frozen =
    status === "issued" ? await frozenCounterparty(db, orgId, rest) : {};

  return translateDbError(async () => {
    let { number, seriesId } = input;
    const numbered =
      issuer === "opentab" &&
      direction === "sale" &&
      (kind === "quote" || status !== "draft");
    if (numbered && !number) {
      ({ number, seriesId } = await allocateNumber(
        db,
        orgId,
        kind,
        seriesId,
        input.issueDate,
      ));
    }
    const id = randomUUID();
    await db.insert(documents).values({
      ...rest,
      ...frozen,
      dueDate,
      id,
      origin: input.origin,
      issueDate: input.issueDate,
      currencyCode: input.currencyCode,
      exchangeRate,
      pricesIncludeTax: input.pricesIncludeTax ?? false,
      orgId,
      kind,
      direction,
      typeCode: TYPE_CODE[kind],
      issuer,
      status,
      amountsMode: content.mode,
      ...numberColumns(number),
      seriesId: seriesId ?? null,
      issuedAt:
        input.issuedAt ?? (status === "issued" ? new Date() : undefined),
    });
    const totals = await writeContent(
      db,
      orgId,
      {
        id,
        currencyCode: input.currencyCode,
        pricesIncludeTax: input.pricesIncludeTax ?? false,
      },
      content,
    );
    return { id, number: number ?? null, totals };
  });
}

/**
 * The due date a new sale gets when none is stated (absent, not null): the issue
 * date plus the contact's payment terms, 0 days meaning due on the issue date.
 * Only OpenTab's own manual invoices and debit notes take one; no terms, no date.
 */
export async function defaultDueDate(
  db: Db,
  input: {
    orgId: string;
    kind: Kind;
    origin: string;
    issuer: string;
    issueDate: string;
    contactId?: string | null;
    dueDate?: string | null;
  },
): Promise<string | null | undefined> {
  if (input.dueDate !== undefined) return input.dueDate;
  const takes =
    input.issuer === "opentab" &&
    input.origin === "manual" &&
    (input.kind === "invoice" || input.kind === "debit_note");
  if (!takes || !input.contactId) return undefined;
  const [contact] = await db
    .select({ terms: contacts.defaultPaymentTerms })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)),
    );
  return contact?.terms == null
    ? undefined
    : addDaysIso(input.issueDate, contact.terms);
}

async function findByKey(
  db: Db,
  orgId: string,
  key: string,
): Promise<
  | { id: string; number: string | null; totals: Totals; kind: string }
  | undefined
> {
  const [row] = await db
    .select()
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.importIdempotencyKey, key)),
    );
  if (!row) return undefined;
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    totals: {
      lineNetTotal: row.lineNetTotal,
      taxExclusiveTotal: row.taxExclusiveTotal,
      vatTotal: row.vatTotal,
      taxInclusiveTotal: row.taxInclusiveTotal,
      withholdingTotal: row.withholdingTotal,
      otherTaxTotal: row.otherTaxTotal,
      payableTotal: row.payableTotal,
    },
  };
}

/** The stored document answers a repeat, unless the key was used for another kind of document. */
function replay(
  {
    kind: storedKind,
    ...stored
  }: NonNullable<Awaited<ReturnType<typeof findByKey>>>,
  kind: Kind,
) {
  if (storedKind !== kind) {
    throw new InvalidContentError(
      "key_other_kind",
      "The key belongs to another kind of document",
    );
  }
  return { ...stored, created: false };
}

/**
 * `createDocument` for a caller that may repeat itself (a form's double click,
 * a retried machine call): the same key in the same organisation gives the
 * stored document and `created: false`. The insert runs in a nested
 * transaction, so when two calls meet on the key's unique index the loser rolls
 * back to its own savepoint (number included), reads the winner's row and
 * answers with it. Any other conflict is thrown.
 */
export async function createDocumentOnceWith(
  db: Db,
  input: NewDocument & { importIdempotencyKey: string },
  opts: { supplierOptional?: boolean } = {},
): Promise<{
  id: string;
  number: string | null;
  totals: Totals;
  created: boolean;
}> {
  const { orgId, importIdempotencyKey: key } = input;
  const stored = await findByKey(db, orgId, key);
  if (stored) return replay(stored, input.kind);
  try {
    const made = await db.transaction((tx) =>
      createDocumentWith(tx, input, opts),
    );
    return { ...made, created: true };
  } catch (e) {
    // Whichever rule the loser met first (the key or a number the winner used too), the winner's row answers.
    if (e instanceof DocumentConflictError && e.code === "duplicate") {
      const winner = await findByKey(db, orgId, key);
      if (winner) return replay(winner, input.kind);
    }
    throw e;
  }
}

/** The public writers: the supplier rule of a booked bill always applies. */
export const createDocument = (db: Db, input: NewDocument) =>
  createDocumentWith(db, input);
export const createDocumentOnce = (
  db: Db,
  input: NewDocument & { importIdempotencyKey: string },
) => createDocumentOnceWith(db, input);
