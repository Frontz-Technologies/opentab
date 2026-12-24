import { z } from "zod";
import { and, asc, count, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { contacts, documents, jobOutbox } from "@opentab/db/schema";
import {
  DIRECTION,
  KINDS,
  KIND_STATUSES,
  applyTransition,
  createDocument,
  entriesOf,
  recordPayment,
  restoreDocument,
  softDeleteDocument,
  updateDocument,
  type HeaderChanges,
  type Kind,
} from "@/lib/books";
import {
  createDocumentSchema,
  documentIdSchema,
  recordPaymentSchema,
  searchDocumentsSchema,
  updateDocumentSchema,
} from "@/lib/entities";
import { enqueueInTx, QUEUE } from "@/lib/jobs";
import {
  defineCapability,
  type Capability,
  type Surface,
} from "../../core/define";
import { defineEntity } from "../../core/entities";
import { reasonError } from "../../core/errors";
import { lookUpRate } from "./rate";
import { translate } from "./errors";
import {
  detail,
  joinContact,
  rowOf,
  summary,
  summaryOf,
  viewOf,
  type Row,
} from "./view";
import type { Db } from "@opentab/db";

/** The fields a caller sent: blank text is already null, an absent key stays absent. */
const compact = <T extends object>(input: T): T =>
  Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined),
  ) as T;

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
  return { kind, noun: kind.replace(/_/g, " "), surfaces, reads, writes, act };
}
type Kit = ReturnType<typeof kitFor>;

function searchCap(k: Kit) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  return defineCapability({
    ...reads,
    name: `search_${kind}s`,
    operation: "search",
    title: `Search ${noun}s`,
    description: `Finds ${noun}s by number or name, status, contact and date; one page and the real count.`,
    input: searchDocumentsSchema,
    output: z.object({ items: z.array(summary), total: z.number().int() }),
    handler: async (ctx, input) => {
      if (input.status && !KIND_STATUSES[kind].includes(input.status)) {
        throw reasonError(
          "invalid_input",
          `${noun} statuses: ${KIND_STATUSES[kind].join(", ")}`,
          "unknown_status",
        );
      }
      const q = input.query?.trim().replace(/[\\%_]/g, "\\$&");
      const like = q ? `%${q}%` : null;
      const filter = and(
        eq(documents.orgId, ctx.principal.orgId),
        eq(documents.kind, kind),
        isNull(documents.deletedAt),
        input.status ? eq(documents.status, input.status) : undefined,
        input.contactId ? eq(documents.contactId, input.contactId) : undefined,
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
        .limit(input.limit ?? 20);
      const items = [];
      for (const r of found) items.push(await summaryOf(ctx.db, r.doc, r.name));
      return { items, total: n };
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
    description: `Returns one ${noun} with its lines, totals and the actions it allows now.`,
    input: documentIdSchema,
    output: detail,
    handler: (ctx, { id }) => viewOf(ctx.db, ctx.principal.orgId, id, kind),
  });
}

function createCap(k: Kit) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  return defineCapability({
    ...writes,
    name: `create_${kind}`,
    operation: "create",
    risk: "R1",
    title: `Create ${noun}`,
    description: `Creates a ${noun}. A dry run returns the contact, due date, lines and totals the save would give, and changes nothing.`,
    input: createDocumentSchema(kind),
    prepare: (input, orgId) =>
      lookUpRate(orgId, {
        currency: input.currencyCode,
        rate: input.exchangeRate,
        date: input.issueDate,
      }),
    handler: async (ctx, input, rate) => {
      const { orgId } = ctx.principal;
      const { lines, ...header } = input;
      try {
        const { id } = await createDocument(ctx.db, {
          ...compact(header),
          orgId,
          kind,
          origin: "manual",
          exchangeRate: input.exchangeRate ?? rate,
          content: { mode: "computed", lines },
        });
        return await viewOf(ctx.db, orgId, id, kind);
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
    description: `Changes a ${noun}. Send only the fields to change; \`lines\` replaces all lines.`,
    input: updateDocumentSchema(kind),
    prepare: (input, orgId) =>
      lookUpRate(orgId, {
        currency: input.currencyCode,
        rate: input.exchangeRate,
        date: input.issueDate,
        documentId: input.id,
      }),
    handler: (ctx, { id, lines, ...header }, rate) =>
      act(ctx, id, (orgId) =>
        updateDocument(ctx.db, {
          orgId,
          documentId: id,
          changes: {
            ...compact(header),
            ...(header.currencyCode && {
              exchangeRate: header.exchangeRate ?? rate,
            }),
          } as HeaderChanges,
          content: lines && { mode: "computed", lines },
        }),
      ),
  });
}

/** A delivery of this document is already waiting in the outbox. */
async function waiting(db: Db, documentId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.queue, QUEUE.SEND_DOCUMENT),
        isNull(jobOutbox.failedAt),
        sql`${jobOutbox.payload}->>'documentId' = ${documentId}`,
      ),
    )
    .limit(1);
  return !!row;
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
    input: documentIdSchema,
    handler: (ctx, input) =>
      act(ctx, input.id, async (orgId) => {
        const target = { orgId, documentId: input.id };
        if (isDelete) return softDeleteDocument(ctx.db, target);
        if (action === "restore") return restoreDocument(ctx.db, target);
        await applyTransition(ctx.db, {
          ...target,
          action,
          now: ctx.now(),
        });
        // A second send while a delivery waits queues none.
        if (action === "send" && !(await waiting(ctx.db, input.id))) {
          await enqueueInTx(ctx.db, orgId, QUEUE.SEND_DOCUMENT, {
            orgId,
            documentId: input.id,
          });
        }
      }),
  });
}

function paymentCap(k: Kit) {
  const { kind, noun, surfaces, reads, writes, act } = k;
  return defineCapability({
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
        payerDiffers = !!input.contactId && input.contactId !== doc.contactId;
      });
      return {
        ...view,
        paymentId,
        notice: payerDiffers ? ("payer_differs" as const) : null,
      };
    },
  });
}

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
  const k = kitFor(kind, spec.surfaces);
  const actions: string[] = entriesOf(kind).map((e) => e.action);
  const idActs = actions.filter(
    (a) => !["update", "convert", "record_payment"].includes(a),
  );
  if (actions.includes("delete")) idActs.push("restore");
  const caps: Capability[] = [
    searchCap(k),
    getCap(k),
    createCap(k),
  ] as Capability[];
  if (actions.includes("update")) caps.push(updateCap(k) as Capability);
  for (const action of idActs) caps.push(actCap(k, action) as Capability);
  if (actions.includes("record_payment"))
    caps.push(paymentCap(k) as Capability);
  return caps;
}

/** Where each kind is offered; the PR with its screens adds it (`invoice: ["web", "agent", "mcp"]`). */
const DOCUMENT_SURFACES: Partial<Record<Kind, readonly Surface[]>> = {};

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
