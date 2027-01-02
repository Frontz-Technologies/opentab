/** What a sync writes between a stored record and documents that exist. */
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { documents, INBOX_ITEM_SOURCE, inboxItems } from "@opentab/db/schema";
import { KINDS, PeriodClosedError } from "@/lib/books";
import {
  answerSentCopy,
  creditedReferences,
  flagSentCancelled,
} from "@/lib/country";
import {
  linkCredit,
  linkSentRecord,
  OrgLockTimeoutError,
  parentsOfReferences,
  raiseNumberConflict,
  takeOrgTurn,
} from "@/lib/inbox";
import type { HandlerContext } from "../core/context";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";
import { kindOf } from "./documents/kind-of";

const id = z.uuid();
const written = { documentId: id, documentKind: z.enum(KINDS) };

/** The record under the organisation's turn. */
async function lockedRecord(ctx: HandlerContext, inboxItemId: string) {
  const { orgId } = ctx.principal;
  await takeOrgTurn(ctx.db, orgId);
  const [row] = await ctx.db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, inboxItemId)));
  if (!row) throw new CapabilityError("not_found", "Not found");
  return row;
}

const busyElse = (e: unknown) => {
  if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
  throw e;
};

export const confirmSentDocument = defineCapability({
  name: "confirm_sent_document",
  entity: "source_record",
  operation: "act",
  action: "confirm_sent",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["job"],
  title: "Confirm a sent document",
  description:
    "Answers an unclear send of our own document from the record read back, or raises a card.",
  input: z.object({ inboxItemId: id, documentId: id }),
  output: z.discriminatedUnion("kind", [
    z.object({
      kind: z.enum(["confirmed", "settled_cancelled", "differs", "cancelled"]),
      ...written,
    }),
    z.object({ kind: z.enum(["unchanged", "busy"]) }),
  ]),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: (_input, out) =>
    "documentId" in out
      ? { entityId: out.documentId, entity: out.documentKind }
      : null,
  handler: async (ctx, { inboxItemId, documentId }) => {
    const { orgId } = ctx.principal;
    const unchanged = { kind: "unchanged" as const };
    try {
      const row = await lockedRecord(ctx, inboxItemId);
      // Only what we transmitted can be a copy of our own document.
      if (row.source !== INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED) return unchanged;
      const kind = await answerSentCopy(ctx.db, orgId, row, documentId);
      if (kind === "unchanged") return unchanged;
      const target = { inboxItemId, documentId };
      if (kind === "differs") {
        const added = await raiseNumberConflict(
          ctx.db,
          orgId,
          inboxItemId,
          documentId,
        );
        if (!added) return unchanged;
      } else if (kind === "cancelled") {
        if (!(await flagSentCancelled(ctx.db, orgId, target))) return unchanged;
      } else {
        await linkSentRecord(ctx.db, orgId, inboxItemId, documentId);
      }
      return { kind, documentId, documentKind: await kindOf(ctx, documentId) };
    } catch (e) {
      return busyElse(e);
    }
  },
});

export const linkSourceCredit = defineCapability({
  name: "link_source_credit",
  entity: "source_record",
  operation: "act",
  action: "link_credit",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["job"],
  title: "Link a received credit",
  description:
    "Links the credit of a stored record to the documents the record names.",
  input: z.object({ inboxItemId: id }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("linked"), ...written }),
    z.object({ kind: z.enum(["unchanged", "busy"]) }),
    z.object({ kind: z.literal("refused"), code: z.literal("period_closed") }),
  ]),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: (_input, out) =>
    out.kind === "linked"
      ? { entityId: out.documentId, entity: out.documentKind }
      : null,
  handler: async (ctx, { inboxItemId }) => {
    const { orgId } = ctx.principal;
    const unchanged = { kind: "unchanged" as const };
    try {
      const row = await lockedRecord(ctx, inboxItemId);
      if (!row.documentId || !row.rawPayloadJson) return unchanged;
      const [credit] = await ctx.db
        .select({
          id: documents.id,
          kind: documents.kind,
          status: documents.status,
          payableTotal: documents.payableTotal,
          issuer: documents.issuer,
        })
        .from(documents)
        .where(
          and(eq(documents.orgId, orgId), eq(documents.id, row.documentId)),
        );
      const kind = credit?.kind;
      if (
        !credit ||
        // Our own credit note was linked when it was made.
        credit.issuer === "opentab" ||
        credit.status === "void" ||
        (kind !== "credit_note" && kind !== "supplier_credit")
      ) {
        return unchanged;
      }
      const references = creditedReferences(row);
      // A savepoint: a closed period leaves no link of the several.
      const added = await ctx.db.transaction(async (tx) => {
        const parents = await parentsOfReferences(
          tx,
          orgId,
          kind,
          row.source,
          references,
        );
        const named = new Set(references).size;
        return linkCredit(tx, orgId, credit, parents, named);
      });
      if (!added) return unchanged;
      return {
        kind: "linked" as const,
        documentId: credit.id,
        documentKind: await kindOf(ctx, credit.id),
      };
    } catch (e) {
      if (e instanceof PeriodClosedError) {
        return { kind: "refused" as const, code: "period_closed" as const };
      }
      return busyElse(e);
    }
  },
});
