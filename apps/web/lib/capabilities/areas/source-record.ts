/** What a background job writes to the books; `job` is the only surface. */
import { QueryError, toQueryError } from "@opentab/db/query-error";
import { z, ZodError } from "zod";
import { and, eq } from "drizzle-orm";
import { inboxItems, type InboxItem } from "@opentab/db/schema";
import { FileGoneError, KINDS } from "@/lib/books";
import { createLogger, scrubText } from "@/lib/logging";
import { sourceSettleOptions } from "@/lib/country";
import {
  askUnstored,
  attachSourceFile,
  BuildError,
  cancelInTurn,
  correctInTurn,
  documentOf,
  noteBuildFailure,
  OrgLockTimeoutError,
  priceCorrection,
  priceStoredRow,
  settleInTurn,
  sourceRecordSchema,
  type Pricing,
} from "@/lib/inbox";
import type { HandlerContext } from "../core/context";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";
import { kindOf } from "./documents/kind-of";

export const attachSourceDocument = defineCapability({
  name: "attach_source_document",
  entity: "file",
  operation: "act",
  action: "attach_source",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["job"],
  title: "Attach the PDF of a received record",
  description:
    "Puts the fetched PDF of a linked record on its bill or invoice.",
  input: z.object({ inboxItemId: z.uuid(), fileId: z.uuid() }),
  output: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("attached"),
      documentId: z.uuid(),
      documentKind: z.enum(KINDS),
    }),
    z.object({
      kind: z.enum([
        "skipped_user_file",
        "already_has_file",
        "gone",
        /** Another import holds the organisation's turn: try again. */
        "busy",
      ]),
    }),
  ]),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: (_input, out) =>
    out.kind === "attached"
      ? { entityId: out.documentId, entity: out.documentKind }
      : null,
  handler: async (ctx, { inboxItemId, fileId }) => {
    try {
      const { orgId } = ctx.principal;
      const out = await attachSourceFile(ctx.db, orgId, inboxItemId, fileId);
      if (out.kind === "not_found") throw notFound();
      if (out.kind !== "attached") return { kind: out.kind };
      const documentKind = await kindOf(ctx, out.documentId);
      return { ...out, documentKind };
    } catch (e) {
      if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
      throw e instanceof FileGoneError ? notFound() : e;
    }
  },
});

const log = createLogger("source-record");

/** What failed: a query by its summary, any other error scrubbed. */
const causeOf = (e: unknown) => {
  const seen = toQueryError(e);
  return seen instanceof QueryError ? seen.message : scrubText(String(seen));
};

const id = z.uuid();
/** The read is not on its row: the sync holds the page. */
const NOT_STORED = "not_stored";
const item = { inboxItemId: id };
const document = { documentKind: z.enum(KINDS).optional() };

const booked = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("created"),
    ...item,
    ...document,
    documentId: id,
  }),
  z.object({
    kind: z.literal("created_invoice"),
    ...item,
    ...document,
    documentId: id,
  }),
  z.object({
    kind: z.literal("created_credit_note"),
    ...item,
    ...document,
    documentId: id,
  }),
  z.object({
    kind: z.literal("linked"),
    ...item,
    ...document,
    documentId: id.optional(),
  }),
  z.object({ kind: z.literal("flagged"), ...item, flagIds: z.array(id) }),
  z.object({ kind: z.enum(["duplicate", "ignored", "unmatched"]), ...item }),
  /** `busy`: another write holds the turn, or the row changed since its rate was asked. */
  /** `updated`: a re-read record was stored and nothing else followed. */
  z.object({ kind: z.enum(["unchanged", "busy", "updated"]) }),
  z.object({ kind: z.literal("refused"), code: z.string() }),
]);

async function isRecord(ctx: HandlerContext, id: string) {
  const [row] = await ctx.db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(eq(inboxItems.orgId, ctx.principal.orgId), eq(inboxItems.id, id)),
    );
  return !!row;
}

export const sourceRecordEntity = defineEntity({
  name: "source_record",
  title: "source record",
  description: "A record a sync or a mail brought in.",
  singleton: false,
});

/**
 * Books a row in the command's write; a refusal undoes the booking and keeps its
 * note. `keep`: any other failure does too, so the write around it stays.
 */
async function settle(
  ctx: HandlerContext,
  db: HandlerContext["db"],
  inboxItemId: string,
  pricing: Pricing | null,
  keep = false,
) {
  const { orgId } = ctx.principal;
  let row: InboxItem | undefined;
  try {
    // A savepoint: what a refusal wrote is undone.
    return await db.transaction((tx) =>
      settleInTurn(tx, orgId, inboxItemId, pricing, (found) => {
        row = found;
        return sourceSettleOptions(found);
      }),
    );
  } catch (e) {
    const code =
      e instanceof BuildError
        ? e.code
        : e instanceof ZodError
          ? "invalid_record"
          : keep && !(e instanceof OrgLockTimeoutError)
            ? "record_failed"
            : null;
    if (!row?.externalRef || !code) throw e;
    if (code === "record_failed") {
      log.warn("booking failed", { orgId, inboxItemId, error: causeOf(e) });
    }
    await noteBuildFailure(db, orgId, row.source, row.externalRef, e);
    return { kind: "refused" as const, code };
  }
}

/** Runs one write of a record and names the kind of the document it made. */
async function written(
  ctx: HandlerContext,
  inboxItemId: string,
  write: () => Promise<z.infer<typeof booked>>,
) {
  try {
    const out = await write();
    // A row of another organisation is never seen by the write.
    if (out.kind === "unchanged" && !(await isRecord(ctx, inboxItemId))) {
      throw new CapabilityError("not_found", "Not found");
    }
    const documentId = documentOf(out);
    return documentId
      ? { ...out, documentKind: await kindOf(ctx, documentId) }
      : out;
  } catch (e) {
    if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
    throw e;
  }
}

const recordAudit = (inboxItemId: string, out: z.infer<typeof booked>) => {
  const documentId = documentOf(out);
  if ("documentKind" in out && documentId) {
    return { entityId: documentId, entity: out.documentKind };
  }
  return { entityId: inboxItemId };
};

const sourceWrite = {
  entity: "source_record",
  operation: "act",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["job"],
  output: booked,
} as const;

export const bookSourceRecord = defineCapability({
  ...sourceWrite,
  name: "book_source_record",
  action: "book_source",
  title: "Book a received record",
  description: "Links or drafts the bill or invoice of a stored source record.",
  input: z.object({ inboxItemId: id }),
  prepare: ({ inboxItemId }, orgId) => priceStoredRow(orgId, inboxItemId),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: ({ inboxItemId }, out) =>
    documentOf(out) || out.kind === "flagged" || out.kind === "ignored"
      ? recordAudit(inboxItemId, out)
      : null,
  handler: (ctx, { inboxItemId }, pricing) =>
    written(ctx, inboxItemId, () => settle(ctx, ctx.db, inboxItemId, pricing)),
});

/** What a re-read states of a record; a field it leaves out stays. */
const correction = sourceRecordSchema
  .pick({
    source: true,
    direction: true,
    amount: true,
    sourceGrossAmount: true,
    selfAssessedVat: true,
    bookedVat: true,
    withheldAmount: true,
    reviewReason: true,
    sourceUid: true,
    bareNumber: true,
    counterpartyName: true,
    counterpartyTaxId: true,
    counterpartyCountry: true,
    rawPayload: true,
    kind: true,
    documentNumber: true,
    currency: true,
    issueDate: true,
    paidOnSpot: true,
    creditParkReason: true,
  })
  .partial({ kind: true });

export const applySourceCorrection = defineCapability({
  ...sourceWrite,
  name: "apply_source_correction",
  action: "correct_source",
  title: "Apply a re-read record",
  description:
    "Stores what a source now says of a record and books or asks about it.",
  input: z.object({
    inboxItemId: id,
    record: correction,
    manualOnly: z.boolean().optional(),
  }),
  prepare: ({ inboxItemId, record, manualOnly }, orgId) =>
    priceCorrection(orgId, inboxItemId, record, manualOnly),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: ({ inboxItemId }, out) =>
    out.kind === "unchanged" || out.kind === "busy"
      ? null
      : recordAudit(inboxItemId, out),
  handler: (ctx, { inboxItemId, record, manualOnly }, pricing) =>
    written(ctx, inboxItemId, () =>
      ctx.db.transaction(async (tx) => {
        const { orgId } = ctx.principal;
        try {
          // One write: a booking that cannot run now stores nothing either.
          return await tx.transaction(async (inner) => {
            const stored = await correctInTurn(
              inner,
              orgId,
              inboxItemId,
              record,
              manualOnly,
              sourceSettleOptions,
            );
            return stored.kind === "settle"
              ? settle(ctx, inner, inboxItemId, pricing, true)
              : stored;
          });
        } catch (e) {
          if (e instanceof OrgLockTimeoutError) throw e;
          log.warn("record not stored", {
            orgId,
            inboxItemId,
            error: causeOf(e),
          });
          await askUnstored(tx, orgId, inboxItemId, record);
          return { kind: "refused" as const, code: NOT_STORED };
        }
      }),
    ),
});

const notFound = () => new CapabilityError("not_found", "Not found");

export const applySourceCancellation = defineCapability({
  ...sourceWrite,
  name: "apply_source_cancellation",
  action: "cancel_source",
  title: "Apply a cancellation of a received record",
  description:
    "Voids the sale a source cancelled, or asks a person about the record. The cancellation of an ignored record is only stored, with no audit row.",
  input: z.object({
    inboxItemId: id,
    cancellationMark: z.string().min(1).max(255).optional(),
    /** No run will book the record any more. */
    gaveUp: z.boolean().optional(),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("voided"),
      documentId: id,
      documentKind: z.enum(KINDS),
    }),
    z.object({
      kind: z.enum([
        "waiting",
        "carded",
        "answered",
        "unchanged",
        "failed",
        "busy",
      ]),
    }),
  ]),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: ({ inboxItemId }, out) => {
    if (out.kind === "voided") {
      return { entityId: out.documentId, entity: out.documentKind };
    }
    return ["unchanged", "failed", "busy"].includes(out.kind)
      ? null
      : { entityId: inboxItemId };
  },
  handler: async (ctx, { inboxItemId, cancellationMark, gaveUp }) => {
    try {
      const out = await ctx.db.transaction((tx) =>
        cancelInTurn(
          tx,
          ctx.principal.orgId,
          inboxItemId,
          cancellationMark,
          !!gaveUp,
        ),
      );
      if (!out) throw notFound();
      if (out.kind !== "voided") return out;
      return { ...out, documentKind: await kindOf(ctx, out.documentId) };
    } catch (e) {
      if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
      throw e;
    }
  },
});
