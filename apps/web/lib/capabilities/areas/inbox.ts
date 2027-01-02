import { z } from "zod";
import { fillMissingVat, prepareReceivedFromRow } from "@/lib/country";
import { KINDS } from "@/lib/books";
import { confirmedPaymentsSchema, sourceChangeSchema } from "@/lib/entities";
import {
  confirmNoVatWith,
  createBillFromRecord,
  FLAG_ACTIONS,
  ignoreSourceRecord,
  OrgLockTimeoutError,
  planBillFromRecord,
  planFlagBill,
  resolveFlag,
  type CardSubject,
  type NotDraftableReason,
} from "@/lib/inbox";
import { userOf } from "../core/context";
import { defineCapability } from "../core/define";
import { CapabilityError, reasonError } from "../core/errors";
import { translate } from "./documents/errors";
import { kindOf } from "./documents/kind-of";

const base = {
  entity: "bill",
  operation: "act",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["web"],
  revalidate: () => ["/inbox", "/expenses", "/dashboard", "/reports"],
} as const;

/** A turn that did not come is an answer, not an error. */
export const busy = (e: unknown) => {
  if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
  throw translate(e, "bill");
};

const notFound = () => new CapabilityError("not_found", "Not found");

/**
 * A record that could not be booked. `carded` and `needs_supplier` are answers
 * and not errors because the card or the reason they stored must be committed:
 * an error would roll it back. Anything else is a refusal.
 */
function notBooked(reason: NotDraftableReason | undefined) {
  if (reason === "duplicate_found" || reason === "amount_mismatch") {
    return { kind: "carded" as const, reason };
  }
  if (reason === "supplier_required") {
    return { kind: "needs_supplier" as const };
  }
  throw reasonError(
    "invalid_state",
    "This cannot be done",
    reason ?? "unsupported",
  );
}

const outcome = <const K extends readonly [string, ...string[]]>(kinds: K) =>
  z.object({
    kind: z.enum(kinds),
    /** The bill that was made or linked. */
    expenseId: z.uuid().optional(),
    /** Why a card was raised. */
    reason: z.string().optional(),
  });

/** An answer that left no document names its card. */
const cardRef = (flagId: string) => ({
  entityId: flagId,
  entity: "inbox_flag",
});

export const resolveInboxFlag = defineCapability({
  ...base,
  name: "resolve_inbox_flag",
  action: "resolve_flag",
  title: "Answer a card in the inbox",
  description:
    "Settles one open card of the inbox with the answer of one of its buttons.",
  input: z
    .object({
      flagId: z.uuid(),
      action: z.enum(FLAG_ACTIONS),
      /** For `use_source`: the amounts the person was shown. */
      shown: sourceChangeSchema.optional(),
      /** For `same_document`: the payments the person confirmed. */
      confirmed: confirmedPaymentsSchema,
    })
    .refine((v) => v.action !== "use_source" || v.shown, {
      path: ["shown"],
      message: "required",
    }),
  output: outcome([
    "resolved",
    "dismissed",
    "created",
    "linked",
    /** The card or its record is no longer what the person saw. */
    "changed",
    "payments_changed",
    "carded",
    "needs_supplier",
    "busy",
  ]).extend({
    /** The card's record, and the bill or sale the answer left it on. */
    inboxItemId: z.uuid().optional(),
    documentId: z.uuid().optional(),
    documentKind: z.enum(KINDS).optional(),
  }),
  audit: ({ flagId }, out) => ({
    ...(out.documentId
      ? { entityId: out.documentId, entity: out.documentKind }
      : cardRef(flagId)),
    inboxItemId: out.inboxItemId,
  }),
  refused: ({ flagId }) => cardRef(flagId),
  prepare: (input, orgId) =>
    input.action === "not_duplicate"
      ? planFlagBill(orgId, input.flagId, prepareReceivedFromRow)
      : Promise.resolve(null),
  handler: async (ctx, { flagId, action, shown, confirmed }, plan) => {
    const { orgId } = ctx.principal;
    const userId = userOf(ctx);
    let about: CardSubject = {};
    try {
      const out = await resolveFlag(ctx.db, orgId, flagId, action, {
        userId,
        expected: shown,
        confirmed,
        afterLink: fillMissingVat,
        plan,
        settled: (subject) => {
          about = subject;
        },
      });
      if (out.kind === "not_found") throw notFound();
      const answer = out.kind === "unsupported" ? notBooked(out.reason) : out;
      return { ...answer, ...about };
    } catch (e) {
      return busy(e);
    }
  },
});

export const confirmNoVat = defineCapability({
  ...base,
  name: "confirm_no_vat",
  action: "confirm_no_vat",
  title: "Confirm that a bill has no VAT",
  description: "Records that a bill with zero VAT is correct.",
  input: z.object({ documentId: z.uuid() }),
  output: outcome(["confirmed"]),
  audit: ({ documentId }) => ({ entityId: documentId }),
  handler: async (ctx, { documentId }) => {
    const out = await confirmNoVatWith(ctx.db, ctx.principal.orgId, documentId);
    if (out.kind === "not_found") throw notFound();
    if (out.kind === "unsupported") {
      throw reasonError("invalid_state", "The bill has VAT", "unsupported");
    }
    return { kind: "confirmed" as const };
  },
});

export const createBillFromInboxRecord = defineCapability({
  ...base,
  name: "create_bill_from_record",
  action: "create_from_record",
  title: "Create a bill from a record in the inbox",
  description: "Books a received record as a bill and links the record to it.",
  input: z.object({ inboxItemId: z.uuid() }),
  output: outcome([
    "created",
    "linked",
    "changed",
    "carded",
    "needs_supplier",
    "busy",
  ]).extend({ documentKind: z.enum(KINDS).optional() }),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: (_input, out) => ({
    entityId: out.expenseId ?? null,
    entity: out.documentKind,
  }),
  prepare: (input, orgId) =>
    planBillFromRecord(orgId, input.inboxItemId, prepareReceivedFromRow),
  handler: async (ctx, { inboxItemId }, plan) => {
    try {
      const out = await createBillFromRecord(
        ctx.db,
        ctx.principal.orgId,
        inboxItemId,
        { afterLink: fillMissingVat, plan },
      );
      if (out.kind === "not_found") throw notFound();
      if (out.kind === "unsupported") return notBooked(out.reason);
      if (out.kind === "changed") return out;
      return {
        kind:
          out.kind === "exists" ? ("linked" as const) : ("created" as const),
        expenseId: out.expenseId,
        documentKind: await kindOf(ctx, out.expenseId),
      };
    } catch (e) {
      return busy(e);
    }
  },
});

export const ignoreInboxItem = defineCapability({
  ...base,
  name: "ignore_inbox_item",
  action: "ignore_inbox_item",
  title: "Ignore a record in the inbox",
  description: "Takes a record off the inbox without booking it.",
  input: z.object({ inboxItemId: z.uuid() }),
  output: outcome(["ignored", "busy"]),
  cause: ({ inboxItemId }) => inboxItemId,
  audit: () => ({ entityId: null }),
  handler: async (ctx, { inboxItemId }) => {
    try {
      const out = await ignoreSourceRecord(
        ctx.db,
        ctx.principal.orgId,
        inboxItemId,
      );
      if (out === "not_found") throw notFound();
      return { kind: "ignored" as const };
    } catch (e) {
      return busy(e);
    }
  },
});
