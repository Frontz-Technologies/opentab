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
import { contacts, documents } from "@opentab/db/schema";
import {
  ACTIONS,
  DIRECTION,
  KINDS,
  applyTransition,
  createDocument,
  recordPayment,
  restoreDocument,
  saveDocumentContent,
  softDeleteDocument,
  updateDocumentHeader,
  type HeaderChanges,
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
import {
  defineCapability,
  type Capability,
  type Surface,
} from "../../core/define";
import { defineEntity } from "../../core/entities";
import { reasonError } from "../../core/errors";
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

/** What every capability of one kind shares. */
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
      const q = input.query?.trim().replace(/[\\%_]/g, "\\$&");
      const like = q ? `%${q}%` : null;
      const filter = and(
        eq(documents.orgId, ctx.principal.orgId),
        eq(documents.kind, kind),
        isNull(documents.deletedAt),
        input.status ? eq(documents.status, input.status) : undefined,
        input.contactId ? eq(documents.contactId, input.contactId) : undefined,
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
          voidReason: (input as { reason?: string | null }).reason ?? undefined,
          now: ctx.now(),
        });
        if (action === "send") {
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
  const actions = ACTIONS[kind].map((e) => e.action);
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
