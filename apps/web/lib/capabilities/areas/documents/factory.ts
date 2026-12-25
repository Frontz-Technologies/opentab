import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { jobOutbox } from "@opentab/db/schema";
import {
  KINDS,
  applyTransition,
  contentOf,
  createSale,
  setCreditLinks,
  ACTIONS,
  DIRECTION,
  recordPayment,
  restoreDocument,
  searchDocuments,
  softDeleteDocument,
  updateDocument,
  type HeaderChanges,
  type Kind,
} from "@/lib/books";
import {
  createDocumentSchema,
  documentActSchema,
  documentIdSchema,
  recordPaymentSchema,
  searchDocumentsSchema,
  updateDocumentSchema,
  voidDocumentSchema,
} from "@/lib/entities";
import { ACTIVITY_TYPE } from "@/lib/entities";
import { enqueueInTx, QUEUE } from "@/lib/jobs";
import {
  defineCapability,
  type Capability,
  type Surface,
} from "../../core/define";
import { defineEntity } from "../../core/entities";
import { reasonError } from "../../core/errors";
import { lookUpRate } from "./rate";
import { ACT_ACTIVITY, recordDocumentActivity } from "./activity";
import { translate } from "./errors";
import { paymentCapabilities, paymentEntity } from "./payments";
import { detail, rowOf, summary, summaryOf, viewOf, type Row } from "./view";
import type { Db } from "@opentab/db";

/** The fields a caller sent: blank text is already null, an absent key stays absent. */
const compact = <T extends object>(input: T): T =>
  Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as T;

async function waiting(db: Db, orgId: string, documentId: string) {
  const [row] = await db
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.orgId, orgId),
        eq(jobOutbox.queue, QUEUE.SEND_DOCUMENT),
        isNull(jobOutbox.failedAt),
        sql`${jobOutbox.payload}->>'documentId' = ${documentId}`,
      ),
    )
    .limit(1);
  return !!row;
}

const R2 = ["issue", "send", "void", "delete"];

function kitFor(kind: Kind, surfaces: readonly Surface[]) {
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
  const act = async (
    ctx: { db: Db; channel: string; principal: { orgId: string } },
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
  return { kind, noun: kind.replace(/_/g, " "), surfaces, reads, writes, act };
}
type Kit = ReturnType<typeof kitFor>;

function searchCap(k: Kit) {
  const { kind, noun, reads } = k;
  return defineCapability({
    ...reads,
    name: `search_${kind}s`,
    operation: "search",
    title: `Search ${noun}s`,
    description: `Finds ${noun}s by number or name, status, contact and issue date, newest first. One page (limit up to 50) with the open balance of each and the total of the whole filter; pass nextCursor back as cursor for the next page.`,
    input: searchDocumentsSchema,
    output: z.object({
      items: z.array(summary),
      total: z.number().int(),
      nextCursor: z.string().nullable(),
    }),
    handler: async (ctx, input) => {
      try {
        const page = await searchDocuments(ctx.db, {
          ...input,
          orgId: ctx.principal.orgId,
          kind,
        });
        return {
          items: page.rows.map((r) =>
            summaryOf(r.doc, r.contactName, r.balance, r.allowedActions),
          ),
          total: page.total,
          nextCursor: page.nextCursor,
        };
      } catch (e) {
        throw translate(e, kind);
      }
    },
  });
}

function getCap(k: Kit) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  return defineCapability({
    ...reads,
    name: `get_${kind}`,
    operation: "get",
    title: `Get ${noun}`,
    description: `Returns one ${noun} with its counterparty, lines, tax base per rate, links, payments, files, open balance and the actions it allows now.`,
    input: documentIdSchema,
    output: detail,
    handler: (ctx, { id }) => viewOf(ctx.db, ctx.principal.orgId, id, kind),
  });
}

/** `create_<kind>` makes a draft; `create_issued_<kind>` makes it, links its credits and issues it in one step (it hands out a number, so it asks). */
function createCap(k: Kit, issued = false) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  const shape = issued
    ? ({
        name: `create_issued_${kind}`,
        operation: "act",
        action: "create_issued",
        target: "entity",
        risk: "R2",
        title: `Create and issue ${noun}`,
        description: `Creates a ${noun}, links its credits and issues it, all or nothing: a refused link or issue leaves nothing, no number included. A dry run returns what the call would give. With \`attemptId\`, saving again gives the first document and \`replayed: true\`.`,
      } as const)
    : ({
        name: `create_${kind}`,
        operation: "create",
        risk: "R1",
        title: `Create ${noun}`,
        description: `Creates a ${noun}. A dry run returns the contact, due date, lines and totals the save would give, and changes nothing. With \`attemptId\`, saving again gives the first document and \`replayed: true\`.`,
      } as const);
  return defineCapability({
    ...writes,
    ...shape,
    input: createDocumentSchema(kind),
    output: detail.extend({ replayed: z.boolean() }),
    prepare: (input, orgId) =>
      lookUpRate(orgId, {
        currency: input.currencyCode,
        rate: input.exchangeRate,
        date: input.issueDate,
      }),
    handler: async (ctx, input, rate) => {
      const { orgId } = ctx.principal;
      const { lines, attemptId, credits, ...header } = input;
      try {
        const doc = {
          ...compact(header),
          orgId,
          kind,
          origin: "manual" as const,
          exchangeRate: input.exchangeRate ?? rate?.rate,
          content: contentOf("computed", lines),
          // The form's attempt: a second save of the same open form gives the first document.
          ...(attemptId && { importIdempotencyKey: `form:${attemptId}` }),
        };
        const made = await createSale(ctx.db, {
          document: doc,
          credits: credits?.map((c) => ({
            toDocumentId: c.documentId,
            amount: c.amount,
          })),
          issue: issued,
          now: ctx.now(),
        });
        const { id } = made;
        if (made.created) {
          await recordDocumentActivity(ctx, {
            kind,
            id,
            type: issued
              ? ACTIVITY_TYPE.DOCUMENT_ISSUED
              : ACTIVITY_TYPE.DOCUMENT_CREATED,
            payload: {
              ...(issued && { created: true }),
              ...(credits && { credits: credits.length }),
            },
          });
        }
        return {
          ...(await viewOf(ctx.db, orgId, id, kind)),
          replayed: !made.created,
        };
      } catch (e) {
        throw translate(e, kind);
      }
    },
  });
}

function updateCap(k: Kit) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  return defineCapability({
    ...writes,
    name: `update_${kind}`,
    operation: "update",
    risk: "R1",
    title: `Update ${noun}`,
    description: `Changes a ${noun}. Send only the fields to change; \`lines\` replaces all lines. A form sends the \`version\` it read with \`get\`: an edit over a newer save is refused as changed elsewhere.`,
    input: updateDocumentSchema(kind),
    prepare: (input, orgId) =>
      lookUpRate(orgId, {
        currency: input.currencyCode,
        rate: input.exchangeRate,
        date: input.issueDate,
        documentId: input.id,
      }),
    handler: (ctx, { id, lines, version, credits, ...header }, rate) =>
      act(ctx, id, async (orgId, row) => {
        await updateDocument(ctx.db, {
          orgId,
          documentId: id,
          changes: {
            ...compact(header),
            ...(rate?.rate && { exchangeRate: rate.rate }),
          } as HeaderChanges,
          seenRate: rate?.seen,
          version,
          content:
            lines &&
            contentOf(row.amountsMode as "computed" | "recorded", lines),
        });
        // After the lines: a credit without an amount takes the new total.
        if (credits) {
          await setCreditLinks(ctx.db, {
            orgId,
            creditId: id,
            links: credits.map((c) => ({
              toDocumentId: c.documentId,
              amount: c.amount,
            })),
          });
        }
        await recordDocumentActivity(ctx, {
          kind,
          id,
          type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
          payload: {
            fields: Object.keys(compact(header)),
            lines: !!lines,
            ...(credits && { credits: credits.length }),
          },
        });
      }),
  });
}

function actCap(k: Kit, action: string) {
  const { kind, noun, surfaces, writes, act } = k;
  const isDelete = action === "delete";
  return defineCapability({
    ...writes,
    name: `${action}_${kind}`,
    operation: isDelete ? "delete" : "act",
    ...(!isDelete && { action, target: "record" as const }),
    risk: R2.includes(action) ? "R2" : "R1",
    surfaces:
      action === "send" ? surfaces.filter((s) => s !== "mcp") : surfaces,
    title: `${action.replace(/_/g, " ")} ${noun}`,
    description:
      action === "send"
        ? `Sends a ${noun} outside OpenTab: the status changes and the delivery is queued in the same transaction.`
        : `Does "${action}" on a ${noun} when its status allows it.`,
    input: action === "void" ? voidDocumentSchema : documentActSchema,
    handler: (
      ctx,
      input: { id: string; reason?: string | null; version?: string },
    ) =>
      act(ctx, input.id, async (orgId) => {
        const target = {
          orgId,
          documentId: input.id,
          version: input.version,
        };
        if (isDelete) await softDeleteDocument(ctx.db, target);
        else if (action === "restore") await restoreDocument(ctx.db, target);
        else {
          await applyTransition(ctx.db, {
            ...target,
            action,
            voidReason: input.reason ?? undefined,
            now: ctx.now(),
          });
        }
        await recordDocumentActivity(ctx, {
          kind,
          id: input.id,
          type: ACT_ACTIVITY[action] ?? ACTIVITY_TYPE.DOCUMENT_UPDATED,
          payload: ACT_ACTIVITY[action] ? undefined : { action },
        });
        if (isDelete || action === "restore") return;
        if (action === "send" && !(await waiting(ctx.db, orgId, input.id))) {
          await enqueueInTx(ctx.db, orgId, QUEUE.SEND_DOCUMENT, {
            orgId,
            documentId: input.id,
          });
        }
      }),
  });
}

function recordPaymentCap(k: Kit) {
  const { kind, noun, writes, act } = k;
  return defineCapability({
    ...writes,
    name: `record_payment_${kind}`,
    operation: "act",
    action: "record_payment",
    target: "record",
    risk: "R1",
    title: `Record payment on ${noun}`,
    description: `Records a payment on a ${noun}, in the currency of the ${noun}; a payment in a foreign currency needs its own exchangeRate. The direction follows the kind. A payer other than the contact of the ${noun} is allowed and noted.`,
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
          contactId: input.contactId ?? doc.contactId,
          orgId,
          direction: DIRECTION[kind] === "sale" ? "in" : "out",
          currencyCode: doc.currencyCode,
          allocations: [{ documentId: id, amount: input.amount }],
        }));
        payerDiffers =
          !!input.contactId &&
          !!doc.contactId &&
          input.contactId !== doc.contactId;
        await recordDocumentActivity(ctx, {
          kind,
          id,
          type: ACTIVITY_TYPE.DOCUMENT_PAID,
          payload: { paymentId },
        });
      });
      return {
        ...view,
        paymentId,
        notice: payerDiffers ? ("payer_differs" as const) : null,
      };
    },
  });
}

/** The capabilities of one kind, read off its action map; the factory adds no rule of its own. */
export function documentKindCapabilities(
  kind: Kind,
  spec: { surfaces: readonly Surface[] },
): Capability[] {
  const k = kitFor(kind, spec.surfaces);
  const actions: string[] = ACTIONS[kind].map((e) => e.action);
  const idActs = actions.filter(
    (a) => !["update", "convert", "record_payment"].includes(a),
  );
  if (actions.includes("delete")) idActs.push("restore");
  const caps: Capability[] = [
    searchCap(k),
    getCap(k),
    createCap(k),
  ] as Capability[];
  if (actions.includes("issue")) caps.push(createCap(k, true) as Capability);
  if (actions.includes("update")) caps.push(updateCap(k) as Capability);
  for (const action of idActs) caps.push(actCap(k, action) as Capability);
  if (actions.includes("record_payment")) {
    caps.push(recordPaymentCap(k) as Capability);
  }
  return caps;
}

/** Where each kind is offered; the PR with its screens adds it (`invoice: ["web", "agent", "mcp"]`). */
const DOCUMENT_SURFACES: Partial<Record<Kind, readonly Surface[]>> = {};

export const documentArea = {
  entities: [
    ...KINDS.map((kind) =>
      defineEntity({
        name: kind,
        title: kind.replace(/_/g, " "),
        description: `A ${kind.replace(/_/g, " ")} document.`,
        singleton: false,
      }),
    ),
    paymentEntity,
  ],
  capabilities: [
    ...KINDS.flatMap((kind) =>
      documentKindCapabilities(kind, {
        surfaces: DOCUMENT_SURFACES[kind] ?? [],
      }),
    ),
    ...(paymentCapabilities({ surfaces: [] }) as Capability[]),
  ],
};
