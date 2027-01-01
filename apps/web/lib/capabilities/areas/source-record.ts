/** What a background job writes to the books; `job` is the only surface. */
import { z, ZodError } from "zod";
import { and, eq } from "drizzle-orm";
import { inboxItems, type InboxItem } from "@opentab/db/schema";
import { FileGoneError, KINDS } from "@/lib/books";
import { sourceSettleOptions } from "@/lib/country";
import {
  attachSourceFile,
  BuildError,
  noteBuildFailure,
  OrgLockTimeoutError,
  priceStoredRow,
  settleInTurn,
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
    const notFound = () => new CapabilityError("not_found", "Not found");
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

const id = z.uuid();
const item = { inboxItemId: id };
const document = { documentKind: z.enum(KINDS).optional() };

const booked = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("created"), ...item, ...document, expenseId: id }),
  z.object({
    kind: z.literal("created_invoice"),
    ...item,
    ...document,
    invoiceId: id,
  }),
  z.object({
    kind: z.literal("created_credit_note"),
    ...item,
    ...document,
    creditNoteId: id,
  }),
  z.object({
    kind: z.literal("linked"),
    ...item,
    ...document,
    expenseId: id.optional(),
    invoiceId: id.optional(),
    creditNoteId: id.optional(),
  }),
  z.object({ kind: z.literal("flagged"), ...item, flagIds: z.array(id) }),
  z.object({ kind: z.enum(["duplicate", "ignored", "unmatched"]), ...item }),
  /** `busy`: another write holds the turn, or the row changed since its rate was asked. */
  z.object({ kind: z.enum(["unchanged", "busy"]) }),
  z.object({ kind: z.literal("refused"), code: z.string() }),
]);

const documentOf = (out: object) => {
  const ids = out as {
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
  };
  return ids.expenseId ?? ids.invoiceId ?? ids.creditNoteId;
};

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

export const bookSourceRecord = defineCapability({
  name: "book_source_record",
  entity: "source_record",
  operation: "act",
  action: "book_source",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["job"],
  title: "Book a received record",
  description: "Links or drafts the bill or invoice of a stored source record.",
  input: z.object({ inboxItemId: id }),
  output: booked,
  prepare: ({ inboxItemId }, orgId) => priceStoredRow(orgId, inboxItemId),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: ({ inboxItemId }, out) => {
    const documentId = documentOf(out);
    if ("documentKind" in out && documentId) {
      return { entityId: documentId, entity: out.documentKind };
    }
    return out.kind === "flagged" || out.kind === "ignored"
      ? { entityId: inboxItemId }
      : null;
  },
  handler: async (ctx, { inboxItemId }, pricing) => {
    const { orgId } = ctx.principal;
    let row: InboxItem | undefined;
    try {
      // A savepoint: a refusal undoes the booking and keeps its note.
      const out = await ctx.db.transaction((tx) =>
        settleInTurn(tx, orgId, inboxItemId, pricing, (found) => {
          row = found;
          return sourceSettleOptions(found);
        }),
      );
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
      const refused = e instanceof BuildError || e instanceof ZodError;
      if (!row?.externalRef || !refused) throw e;
      await noteBuildFailure(ctx.db, orgId, row.source, row.externalRef, e);
      const code = e instanceof BuildError ? e.code : "invalid_record";
      return { kind: "refused" as const, code };
    }
  },
});
