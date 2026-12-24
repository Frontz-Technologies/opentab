import { z } from "zod";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  isNull,
  lte,
  or,
} from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  ACTIONS,
  DIRECTION,
  DocumentConflictError,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  InvalidTotalsInputError,
  InvalidTransitionError,
  PaymentRefusedError,
  PeriodClosedError,
  allowedActionsFor,
  applyTransition,
  createDocument,
  recordPayment,
  restoreDocument,
  saveDocumentContent,
  softDeleteDocument,
  updateDocumentHeader,
  type HeaderChanges,
  KINDS,
  type Kind,
} from "@/lib/books";
import {
  createDocumentSchema,
  documentIdSchema,
  recordPaymentSchema,
  searchDocumentsSchema,
  updateDocumentSchema,
  voidDocumentSchema,
} from "@/lib/entities";
import { enqueueInTx, QUEUE } from "@/lib/jobs";
import { sanitizeUntrusted } from "@/lib/security";
import {
  defineCapability,
  type Capability,
  type Surface,
} from "../../core/define";
import { defineEntity } from "../../core/entities";
import { CapabilityError, reasonError } from "../../core/errors";
import { isoDate, nullableText } from "../output";

const TOTALS =
  "lineNetTotal vatTotal taxInclusiveTotal withholdingTotal otherTaxTotal payableTotal paidTotal".split(
    " ",
  ) as (keyof Row)[];

const summary = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  number: nullableText,
  contactId: z.uuid().nullable(),
  contactName: nullableText,
  counterpartyName: nullableText,
  issueDate: z.string(),
  dueDate: nullableText,
  currencyCode: z.string(),
  totals: z.record(z.string(), z.string()),
  deletedAt: isoDate.nullable(),
  allowedActions: z.array(z.string()),
});
const detail = summary.extend({
  validUntil: nullableText,
  exchangeRate: z.string(),
  pricesIncludeTax: z.boolean(),
  amountsMode: z.string(),
  notes: nullableText,
  terms: nullableText,
  internalNotes: nullableText,
  reason: nullableText,
  reasonNote: nullableText,
  /** Facts to tell the user, as words: credit_amount_unknown (a credit link with no stored amount). */
  notices: z.array(z.string()),
  lines: z.array(
    z.object({
      id: z.uuid(),
      position: z.number().int(),
      name: z.string(),
      description: nullableText,
      productId: z.uuid().nullable(),
      unitCode: nullableText,
      quantity: z.string(),
      unitPrice: z.string(),
      netAmount: z.string(),
      taxes: z.array(
        z.object({
          taxType: z.string(),
          categoryCode: nullableText,
          rate: nullableText,
          amount: z.string(),
        }),
      ),
    }),
  ),
});

type Row = typeof documents.$inferSelect;

const STATE_REASONS =
  "total_below_committed currency_locked recorded_amounts source_file_locked invalid_status empty_document over_credit void_document target_state not_payable exceeds_open_balance payment_voided period_closed not_a_transition".split(
    " ",
  );

const notFound = () => new CapabilityError("not_found", "Document not found");

/** The capability that does an action on this kind; a hint the map names (void_payment) stays as it is. */
const nextName = (kind: Kind, action: string) =>
  action === "restore" || ACTIONS[kind].some((e) => e.action === action)
    ? `${action}_${kind}`
    : action;

/** What lib/books throws, as a typed CapabilityError: fixed text, a reason word, no raw text. */
function translate(e: unknown, kind: Kind): unknown {
  const refuse = (what: string, reason: string, other?: "conflict") =>
    reasonError(
      STATE_REASONS.includes(reason)
        ? "invalid_state"
        : (other ?? "invalid_input"),
      `${what} is refused`,
      reason,
    );
  if (e instanceof DocumentNotFoundError) return notFound();
  if (e instanceof PeriodClosedError) {
    return refuse("A date in a closed fiscal period", "period_closed");
  }
  if (e instanceof InvalidTransitionError) {
    return new CapabilityError(
      "invalid_state",
      `Cannot ${e.action} a ${e.kind} that is ${e.status}; allowed: ${e.allowed.join(", ") || "none"}`,
      { nextActions: e.allowed.map((a) => nextName(kind, a)) },
    );
  }
  if (e instanceof InvalidContentError || e instanceof InvalidLinkError) {
    return refuse("The content", e.code);
  }
  if (e instanceof PaymentRefusedError) {
    return e.code === "payment_not_found"
      ? notFound()
      : refuse("The payment", e.code);
  }
  if (e instanceof DocumentConflictError) {
    const other = e.code === "duplicate" ? "conflict" : undefined;
    return refuse("The document", e.code, other);
  }
  const decimal = e instanceof Error && e.message.startsWith("[DecimalError]");
  if (
    decimal ||
    e instanceof InvalidTotalsInputError ||
    e instanceof RangeError
  ) {
    return refuse("An amount, rate or currency", "invalid_amount");
  }
  // Bad format (22xxx) or a missing value (23502): never the database text.
  const db = e as { code?: string; cause?: { code?: string } };
  const sql = db.cause?.code ?? db.code ?? "";
  if (/^22|^23502$/.test(sql)) return refuse("A value", "invalid_value");
  if (e instanceof Error && e.message.endsWith("is not a status change")) {
    return refuse("This action", "not_a_transition");
  }
  return e;
}

/** The stored row of this kind in the caller's organisation; another kind's id is not found. */
async function rowOf(db: Db, orgId: string, id: string, kind: Kind) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!doc) throw notFound();
  return doc;
}

const joinContact = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);
const clean = (s: string | null) => (s && sanitizeUntrusted(s, 255)) || null;

async function summaryOf(db: Db, doc: Row, contactName: string | null) {
  return {
    ...doc,
    contactName: clean(contactName),
    counterpartyName: clean(doc.counterpartyName),
    totals: Object.fromEntries(TOTALS.map((k) => [k, doc[k] as string])),
    deletedAt: doc.deletedAt?.toISOString() ?? null,
    allowedActions: await allowedActionsFor(db, doc),
  };
}

/** One document with lines, tax rows and allowed actions: the answer of get, create, update and every act. */
async function viewOf(db: Db, orgId: string, id: string, kind: Kind) {
  const [found] = await db
    .select({ doc: documents, name: contacts.displayName })
    .from(documents)
    .leftJoin(contacts, joinContact)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!found) throw notFound();
  const of = (t: typeof documentLines | typeof documentLineTaxes) =>
    and(eq(t.orgId, orgId), eq(t.documentId, id));
  const lines = await db
    .select()
    .from(documentLines)
    .where(of(documentLines))
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(of(documentLineTaxes));
  const [open] = await db
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, id),
        eq(documentLinks.type, "credits"),
        isNull(documentLinks.amount),
      ),
    )
    .limit(1);
  return {
    ...(await summaryOf(db, found.doc, found.name)),
    notices: open ? ["credit_amount_unknown"] : [],
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
  };
}

/** The fields a caller sent: blank text is already null, an absent key stays absent. */
const compact = <T extends object>(input: T): T =>
  Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as T;

const R2 = ["issue", "send", "void", "delete"];

/**
 * The capabilities of one kind, read off its action map; `convert` waits for a
 * lib/books writer that creates the target. The factory adds no rule: it
 * checks the id is a document of THIS kind and calls lib/books. Empty
 * `surfaces` offers nothing to the web, the agent or MCP.
 */
export function documentKindCapabilities(
  kind: Kind,
  spec: { surfaces: readonly Surface[] },
): Capability[] {
  const { surfaces } = spec;
  const noun = kind.replace(/_/g, " ");
  const reads = {
    entity: kind,
    effect: "read" as const,
    risk: "R0" as const,
    permission: "books.read" as const,
    surfaces,
  };
  const writes = {
    ...reads,
    effect: "write" as const,
    permission: "books.write" as const,
    output: detail,
  };
  const caps: unknown[] = [];

  /** Runs one write on a document of this kind and answers with the stored document. */
  const act = async (
    ctx: { db: Db; principal: { orgId: string } },
    id: string,
    run: (orgId: string, row: Row) => Promise<unknown>,
  ) => {
    const { orgId } = ctx.principal;
    try {
      await run(orgId, await rowOf(ctx.db, orgId, id, kind));
      return await viewOf(ctx.db, orgId, id, kind);
    } catch (e) {
      throw translate(e, kind);
    }
  };

  caps.push(
    defineCapability({
      ...reads,
      name: `search_${kind}s`,
      operation: "search",
      title: `Search ${noun}s`,
      description: `Finds ${noun}s by number or name, status, contact and date; one page and the real count.`,
      input: searchDocumentsSchema,
      output: z.object({ items: z.array(summary), total: z.number().int() }),
      handler: async (ctx, input) => {
        const q = input.query?.trim().replace(/[\\%_]/g, "\\$&");
        const like = q ? `%${q}%` : null;
        const filter = and(
          eq(documents.orgId, ctx.principal.orgId),
          eq(documents.kind, kind),
          isNull(documents.deletedAt),
          input.status ? eq(documents.status, input.status) : undefined,
          input.contactId
            ? eq(documents.contactId, input.contactId)
            : undefined,
          input.from ? gte(documents.issueDate, input.from) : undefined,
          input.to ? lte(documents.issueDate, input.to) : undefined,
          like
            ? or(
                ilike(documents.number, like),
                ilike(documents.counterpartyName, like),
                ilike(contacts.displayName, like),
              )
            : undefined,
        );
        const [{ n }] = await ctx.db
          .select({ n: count() })
          .from(documents)
          .leftJoin(contacts, joinContact)
          .where(filter);
        const found = await ctx.db
          .select({ doc: documents, name: contacts.displayName })
          .from(documents)
          .leftJoin(contacts, joinContact)
          .where(filter)
          .orderBy(
            desc(documents.issueDate),
            desc(documents.createdAt),
            asc(documents.id),
          )
          .limit(input.limit ?? 20)
          .offset(input.offset ?? 0);
        const items = [];
        for (const r of found)
          items.push(await summaryOf(ctx.db, r.doc, r.name));
        return { items, total: n };
      },
    }),
    defineCapability({
      ...reads,
      name: `get_${kind}`,
      operation: "get",
      title: `Get ${noun}`,
      description: `Returns one ${noun} with its lines, totals and the actions it allows now.`,
      input: documentIdSchema,
      output: detail,
      handler: (ctx, { id }) => viewOf(ctx.db, ctx.principal.orgId, id, kind),
    }),
    defineCapability({
      ...writes,
      name: `create_${kind}`,
      operation: "create",
      risk: "R1",
      title: `Create ${noun}`,
      description: `Creates a ${noun}. A dry run returns the contact, due date, lines and totals the save would give, and changes nothing.`,
      input: createDocumentSchema(kind),
      handler: async (ctx, input) => {
        const { orgId } = ctx.principal;
        const { lines, ...header } = input;
        try {
          const { id } = await createDocument(ctx.db, {
            ...compact(header),
            orgId,
            kind,
            origin: "manual",
            exchangeRate: input.exchangeRate ?? "1",
            content: { mode: "computed", lines },
          });
          return await viewOf(ctx.db, orgId, id, kind);
        } catch (e) {
          throw translate(e, kind);
        }
      },
    }),
  );

  const actions = ACTIONS[kind].map((e) => e.action);
  if (actions.includes("update")) {
    caps.push(
      defineCapability({
        ...writes,
        name: `update_${kind}`,
        operation: "update",
        risk: "R1",
        title: `Update ${noun}`,
        description: `Changes a ${noun}. Send only the fields to change; \`lines\` replaces all lines.`,
        input: updateDocumentSchema(kind),
        handler: (ctx, { id, lines, ...header }) =>
          act(ctx, id, async (orgId, row) => {
            const changes: HeaderChanges = compact(header);
            const issued = changes.issueDate ?? row.issueDate;
            const due = changes.dueDate ?? row.dueDate;
            if (due && due < issued) {
              throw reasonError(
                "invalid_input",
                "The due date is before the issue date",
                "due_before_issue",
              );
            }
            if (Object.keys(changes).length > 0) {
              await updateDocumentHeader(ctx.db, {
                orgId,
                documentId: id,
                changes,
              });
            }
            if (lines) {
              await saveDocumentContent(ctx.db, {
                orgId,
                documentId: id,
                content: { mode: "computed", lines },
              });
            }
          }),
      }),
    );
  }

  // Delete and restore (the soft delete of a draft) and every status change.
  const idActs = actions.filter(
    (a) => !["update", "convert", "record_payment"].includes(a),
  );
  if (actions.includes("delete")) idActs.push("restore");
  for (const action of idActs) {
    const isDelete = action === "delete";
    caps.push(
      defineCapability({
        ...writes,
        name: `${action}_${kind}`,
        operation: isDelete ? "delete" : "act",
        ...(!isDelete && { action, target: "record" as const }),
        risk: R2.includes(action) ? "R2" : "R1",
        // Sending reaches outside OpenTab: the screen and the agent only.
        surfaces:
          action === "send" ? surfaces.filter((s) => s !== "mcp") : surfaces,
        title: `${action.replace(/_/g, " ")} ${noun}`,
        description:
          action === "send"
            ? `Sends a ${noun} outside OpenTab: the status changes and the delivery is queued in the same transaction.`
            : `Does "${action}" on a ${noun} when its status allows it.`,
        input: action === "void" ? voidDocumentSchema : documentIdSchema,
        handler: (ctx, input) =>
          act(ctx, input.id, async (orgId) => {
            const target = { orgId, documentId: input.id };
            if (isDelete) return softDeleteDocument(ctx.db, target);
            if (action === "restore") return restoreDocument(ctx.db, target);
            await applyTransition(ctx.db, {
              ...target,
              action,
              voidReason:
                (input as { reason?: string | null }).reason ?? undefined,
              now: ctx.now(),
            });
            if (action === "send") {
              await enqueueInTx(ctx.db, orgId, QUEUE.SEND_DOCUMENT, {
                orgId,
                documentId: input.id,
              });
            }
          }),
      }),
    );
  }

  if (actions.includes("record_payment")) {
    caps.push(
      defineCapability({
        ...writes,
        name: `record_payment_${kind}`,
        operation: "act",
        action: "record_payment",
        target: "record",
        risk: "R1",
        title: `Record payment on ${noun}`,
        description: `Records a payment on a ${noun}. A payer other than the document's contact is allowed and noted.`,
        input: recordPaymentSchema,
        output: detail.extend({
          paymentId: z.uuid(),
          notice: z.enum(["payer_differs"]).nullable(),
        }),
        handler: async (ctx, { id, ...input }) => {
          let paymentId = "";
          let payerDiffers = false;
          const view = await act(ctx, id, async (orgId, doc) => {
            ({ paymentId } = await recordPayment(ctx.db, {
              ...compact(input),
              orgId,
              direction: DIRECTION[kind] === "sale" ? "in" : "out",
              currencyCode: doc.currencyCode,
              allocations: [{ documentId: id, amount: input.amount }],
            }));
            payerDiffers =
              !!input.contactId && input.contactId !== doc.contactId;
          });
          return {
            ...view,
            paymentId,
            notice: payerDiffers ? ("payer_differs" as const) : null,
          };
        },
      }),
    );
  }
  return caps as Capability[];
}

/** Where each kind is offered; the PR with its screens adds it (`invoice: ["web", "agent", "mcp"]`). */
export const DOCUMENT_SURFACES: Partial<Record<Kind, readonly Surface[]>> = {};

export const documentArea = {
  entities: KINDS.map((kind) =>
    defineEntity({
      name: kind,
      title: kind.replace(/_/g, " "),
      description: `A ${kind.replace(/_/g, " ")} document.`,
      singleton: false,
    }),
  ),
  capabilities: KINDS.flatMap((kind) =>
    documentKindCapabilities(kind, { surfaces: DOCUMENT_SURFACES[kind] ?? [] }),
  ),
};
