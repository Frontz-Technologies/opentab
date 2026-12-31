import { and, asc, eq, or } from "drizzle-orm";
import {
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { writeContent, type ContentInput, type TaxContent } from "./content";
import { counterpartyChanges } from "./counterparty";
import { assertExemptionCodes } from "./exemption";
import {
  InvalidContentError,
  InvalidLinkError,
  translateDbError,
} from "./errors";
import {
  assertCurrency,
  assertDateOrder,
  assertKnownFields,
  assertNumberEditable,
  assertSupplier,
  resolveRate,
} from "./input";
import { clearCreditLinks, storeCreditLinks, type LinkInput } from "./links";
import { Money } from "./money";
import { DIRECTION, isRecordStatus, type Kind } from "./kinds";
import { assertPeriodOpen } from "./period";
import {
  assertHasLines,
  lockDocument,
  lockWithLinks,
  requireAction,
} from "./state";
import type { DocumentTaxInput, Totals } from "./totals";
import { assertVersion, nextUpdatedAt } from "./version";

/** The header columns an edit may change. The sale kinds can only be edited as drafts, so a client snapshot is frozen once issued; only a purchase document's number (the supplier's) is edited. */
const HEADER_FIELDS = [
  "contactId",
  "counterpartyName",
  "counterpartyTaxId",
  "counterpartyCountry",
  "counterpartyDetails",
  "number",
  "issueDate",
  "dueDate",
  "validUntil",
  "categoryId",
  "notes",
  "terms",
  "internalNotes",
  "reason",
  "reasonNote",
  "currencyCode",
  "exchangeRate",
  "pricesIncludeTax",
] as const;
export type HeaderChanges = Partial<
  Pick<typeof documents.$inferInsert, (typeof HEADER_FIELDS)[number]>
>;

/** Lines as the computed mode takes them: fixed-amount rows (no rate, not VAT) go back to document taxes. */
export async function storedContent(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<ContentInput> {
  const lines = await db
    .select()
    .from(documentLines)
    .where(
      and(
        eq(documentLines.orgId, orgId),
        eq(documentLines.documentId, documentId),
      ),
    )
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(
      and(
        eq(documentLineTaxes.orgId, orgId),
        eq(documentLineTaxes.documentId, documentId),
      ),
    );
  const fixed = new Map<string, DocumentTaxInput>();
  const content = lines.map((l) => ({
    name: l.name,
    description: l.description,
    productId: l.productId,
    unitCode: l.unitCode,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    taxes: taxes
      .filter((t) => t.lineId === l.id)
      .flatMap((t): TaxContent[] => {
        if (t.rate === null && t.taxType !== "vat") {
          const key = `${t.taxType}|${t.categoryCode}`;
          const sum = fixed.get(key);
          fixed.set(key, {
            taxType: t.taxType as DocumentTaxInput["taxType"],
            categoryCode: t.categoryCode,
            amount: new Money(sum?.amount ?? 0).plus(t.amount).toFixed(2),
          });
          return [];
        }
        return [
          {
            taxType: t.taxType as TaxContent["taxType"],
            categoryCode: t.categoryCode,
            rate: t.rate,
            exemptionReasonCode: t.exemptionReasonCode,
            exemptionReasonText: t.exemptionReasonText,
            taxRateId: t.taxRateId,
          },
        ];
      }),
  }));
  return {
    mode: "computed",
    lines: content,
    documentTaxes: [...fixed.values()],
  };
}

const isFresh = (
  doc: { currencyCode: string; issueDate: string },
  seen?: { currencyCode: string; issueDate: string },
) =>
  !seen ||
  (seen.currencyCode === doc.currencyCode && seen.issueDate === doc.issueDate);

/**
 * The one writer of an existing document's header and lines: one lock, one
 * write, and every check on the RESULT (the document as it will be), so a
 * change that only holds together (prices including tax with new gross lines,
 * a currency with its new amounts) passes and a half-valid one writes nothing.
 * `changes` alone recomputes the stored lines when the currency or the tax
 * flag moves; `content` replaces the lines. The action map's `update`, the
 * old and new issue date in open periods, dates in order, a supplier on a
 * booked bill, a rate for a foreign currency and the total still covering
 * what is paid and credited are all checked here.
 */
export async function updateDocumentWith(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    changes?: HeaderChanges;
    content?: ContentInput;
    seenRate?: { currencyCode: string; issueDate: string };
    /** The organisation currency a looked-up exchangeRate was taken against. */
    rateBase?: string;
    /** The `version` the caller read; another write since then is `changed_elsewhere`. Absent: no check. */
    version?: string;
    /** A credit note's links, all of them: sent with new lines or a currency they are checked together, against the links that will be. */
    credits?: Pick<LinkInput, "toDocumentId" | "amount">[];
    /** A rule of another module that looks at the document before and after the write, under the lock; a throw rolls the write back. */
    check?: (before: Document, after: Document) => Promise<void>;
  },
  /**
   * Internal, both for updateBill only: it applies the supplier rule on the
   * result itself, and moves the bill's payment with its amounts.
   */
  opts: { supplierOptional?: boolean; billAmounts?: boolean },
): Promise<Totals | undefined> {
  const { orgId, documentId, content, credits } = input;
  assertKnownFields(input.changes ?? {}, HEADER_FIELDS);
  // A key set to undefined means "not changed", not "cleared".
  const changes = Object.fromEntries(
    Object.entries(input.changes ?? {}).filter(([, v]) => v !== undefined),
  ) as HeaderChanges;
  if (changes.currencyCode !== undefined) assertCurrency(changes.currencyCode);
  // The document, its links and the ones it is about to get, in one statement: no other order of locks.
  const { doc, targets } = await lockWithLinks(
    db,
    orgId,
    documentId,
    credits?.map((c) => c.toDocumentId),
  );
  assertVersion(doc, input.version);
  await requireAction(db, doc, "update");
  assertNoBillAmounts(doc, changes, content, opts.billAmounts);
  Object.assign(changes, await counterpartyChanges(db, orgId, doc, changes));
  if (!isFresh(doc, input.seenRate)) {
    throw new InvalidContentError(
      "stale_rate",
      "The document changed while its rate was looked up",
    );
  }
  const next = { ...doc, ...changes };
  const kind = doc.kind as Kind;
  assertNumberEditable(kind, changes.number);
  if (content && DIRECTION[kind] === "sale" && doc.issuer === "opentab") {
    assertExemptionCodes(content);
  }
  // Drafts are free; booked records stay in open periods.
  if (isRecordStatus(doc.status)) {
    await assertPeriodOpen(db, orgId, [doc.issueDate, changes.issueDate]);
  }
  assertDateOrder(next);
  assertSupplier({ ...next, kind }, opts.supplierOptional);
  if (content && isRecordStatus(doc.status)) {
    assertHasLines(content.lines.length);
  }
  if (credits) await clearCreditLinks(db, doc, credits);
  if (!credits) await assertClientKept(db, doc, changes);
  const currencyChanged =
    changes.currencyCode !== undefined &&
    changes.currencyCode !== doc.currencyCode;
  const recompute =
    !content &&
    (currencyChanged ||
      (changes.pricesIncludeTax !== undefined &&
        changes.pricesIncludeTax !== doc.pricesIncludeTax));
  if (recompute && doc.amountsMode === "recorded") {
    // Amounts stated by the source must not be recomputed; new amounts come with the change.
    throw new InvalidContentError(
      "recorded_amounts",
      "Amounts recorded from a source cannot be recomputed",
    );
  }
  const set: HeaderChanges = { ...changes };
  if (currencyChanged) await assertCurrencyFree(db, orgId, doc);
  if (currencyChanged || changes.exchangeRate !== undefined) {
    set.exchangeRate = await resolveRate(
      db,
      orgId,
      next.currencyCode,
      changes.exchangeRate,
      input.rateBase,
    );
  }
  return translateDbError(async () => {
    const written = await write();
    // After the lines and the currency: a credit without an amount takes the new total.
    if (credits)
      await storeCreditLinks(db, orgId, documentId, targets, credits);
    await input.check?.(doc, await lockDocument(db, orgId, documentId));
    return written;
  });

  async function write(): Promise<Totals | undefined> {
    if (content || recompute) {
      return writeContent(
        db,
        orgId,
        {
          id: documentId,
          currencyCode: next.currencyCode,
          pricesIncludeTax: next.pricesIncludeTax,
        },
        content ?? (await storedContent(db, orgId, documentId)),
        set,
        doc,
      );
    }
    await db
      .update(documents)
      .set({ ...set, updatedAt: nextUpdatedAt(doc.updatedAt) })
      .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
    return undefined;
  }
}

/** The currency stays while the document is paid or has a credit link (the links of a call that replaces them are already gone). */
async function assertCurrencyFree(
  db: Db,
  orgId: string,
  doc: Document,
): Promise<void> {
  const [linked] = await db
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.type, "credits"),
        or(
          eq(documentLinks.fromDocumentId, doc.id),
          eq(documentLinks.toDocumentId, doc.id),
        ),
      ),
    )
    .limit(1);
  if (linked || !new Money(doc.paidTotal).isZero()) {
    throw new InvalidContentError(
      "currency_locked",
      "The currency cannot change once the document is paid or credited",
    );
  }
}

/** A credit note and its invoice belong to one client: the contact of a credit note cannot move while it still links to an invoice (the links of the same call are checked as they are stored). */
async function assertClientKept(
  db: Db,
  doc: Document,
  changes: HeaderChanges,
): Promise<void> {
  const moved =
    changes.contactId !== undefined && changes.contactId !== doc.contactId;
  if (!moved || doc.issuer !== "opentab") return;
  const [linked] = await db
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, doc.orgId),
        eq(documentLinks.type, "credits"),
        eq(documentLinks.fromDocumentId, doc.id),
      ),
    )
    .limit(1);
  if (linked) {
    throw new InvalidLinkError(
      "contact_mismatch",
      "A credit note and its invoice belong to one client",
    );
  }
}

/**
 * A bill's amounts may carry an automatic payment that has to follow them, so
 * only updateBill writes them.
 */
function assertNoBillAmounts(
  doc: Document,
  changes: HeaderChanges,
  content?: ContentInput,
  allowed?: boolean,
) {
  const moves =
    content !== undefined ||
    (["currencyCode", "exchangeRate", "pricesIncludeTax"] as const).some(
      (key) => changes[key] !== undefined && changes[key] !== doc[key],
    );
  if (!allowed && doc.kind === "bill" && moves) {
    throw new InvalidContentError(
      "invalid_status",
      "A bill's amounts are edited with its payment (updateBill)",
    );
  }
}

/** The public writer: the supplier rule of a booked bill always applies. */
export const updateDocument = (
  db: Db,
  input: Parameters<typeof updateDocumentWith>[1],
) => updateDocumentWith(db, input, {});

/** Edits the header only: `updateDocument` without new lines. */
export const updateDocumentHeader = (
  db: Db,
  input: { orgId: string; documentId: string; changes: HeaderChanges },
) => updateDocument(db, input);

/** Replaces the lines (and optionally moves the issue date): `updateDocument` with content. */
export const saveDocumentContent = (
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    issueDate?: string;
    content: ContentInput;
  },
): Promise<Totals> =>
  updateDocument(db, {
    orgId: input.orgId,
    documentId: input.documentId,
    changes: input.issueDate ? { issueDate: input.issueDate } : {},
    content: input.content,
  }) as Promise<Totals>;
