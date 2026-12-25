import { randomUUID } from "node:crypto";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { writeContent, type ContentInput } from "./content";
import { InvalidContentError, translateDbError } from "./errors";
import { frozenCounterparty } from "./counterparty";
import {
  assertCurrency,
  assertDateOrder,
  assertKnownFields,
  assertSupplier,
  resolveRate,
} from "./input";
import { assertHasLines } from "./state";
import { DIRECTION, TYPE_CODE, isRecordStatus, type Kind } from "./kinds";
import { allocateNumber } from "./numbering";
import { assertPeriodOpen } from "./period";
import { KIND_STATUSES } from "./transitions";
import type { Totals } from "./totals";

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
  pricesIncludeTax?: boolean;
  content: ContentInput;
};

/**
 * Creates a document with its lines and totals in one go: a draft, an issued
 * import, or a sale issued elsewhere. It checks the document's own date against
 * closed periods and takes the next number from the series when OpenTab issues
 * it (always for a quote). No `update` rule applies: the row is new.
 */
export async function createDocument(
  db: Db,
  input: NewDocument,
): Promise<{ id: string; number: string | null; totals: Totals }> {
  assertKnownFields(input, [...HEADER_KEYS, ...OTHER_KEYS]);
  assertCurrency(input.currencyCode);
  const { orgId, kind, content } = input;
  const rest = Object.fromEntries(
    HEADER_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]),
  ) as Header;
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
  if (isRecordStatus(status)) {
    await assertPeriodOpen(db, orgId, [input.issueDate]);
  }
  assertDateOrder(input);
  assertSupplier({ ...input, kind, status });

  const exchangeRate = await resolveRate(
    db,
    orgId,
    input.currencyCode,
    input.exchangeRate,
  );
  // An issued document keeps its counterparty as it was at issue.
  const frozen =
    status === "issued" ? await frozenCounterparty(db, orgId, input) : {};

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
      number: number ?? null,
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
