import { z } from "zod";
import { DIRECTION, type Kind } from "@/lib/books";
import {
  applyResolution,
  copiesToCancel,
  prepareResolution,
  SubmissionRefusedError,
  getCountryProvider,
} from "@/lib/country";
import { ACTIVITY_TYPE } from "@/lib/entities";
import { enqueueInTx, QUEUE } from "@/lib/jobs";
import { inOrg } from "@/lib/tenancy";
import { defineCapability, type Capability } from "../../core/define";
import { CapabilityError } from "../../core/errors";
import { recordDocumentActivity } from "./activity";
import { notFound, refuse } from "./errors";
import { queueCancelIfSent, waiting } from "./send-queue";
import { detail, viewOf } from "./view";

type SubmissionKind = "invoice" | "credit_note";

/** A person's answer about a send that stayed unclear. */
const resolveInput = z.object({
  id: z.uuid(),
  integration: z.string().min(1).max(50),
  answer: z.enum(["absent", "present"]),
  externalId: z.string().trim().min(1).max(100).nullish(),
});

const idInput = z.object({ id: z.uuid() });

/** A sale issued elsewhere is the other tool's to void (a sync does it through lib/books). */
export function refuseExternalVoid(
  kind: Kind,
  action: string,
  row: { issuer: string },
) {
  if (
    action === "void" &&
    row.issuer === "external" &&
    DIRECTION[kind] === "sale"
  ) {
    throw refuse("external_document");
  }
}

function translateSubmission(e: unknown) {
  if (!(e instanceof SubmissionRefusedError)) return e;
  if (e.reason === "not_found") return notFound();
  if (e.reason === "lookup_failed") {
    return new CapabilityError("unavailable", "Refused: lookup failed", {
      issues: [{ path: "reason", message: "lookup_failed" }],
    });
  }
  return refuse(
    e.reason,
    e.reason === "changed_elsewhere" || e.reason === "mark_taken"
      ? "conflict"
      : undefined,
  );
}

/** What a caller says about a send of an issued document that got no clear answer. */
function resolveCap(kind: SubmissionKind, surfaces: Capability["surfaces"]) {
  const noun = kind.replace(/_/g, " ");
  return defineCapability({
    entity: kind,
    effect: "write",
    risk: "R2",
    permission: "books.write",
    surfaces,
    name: `resolve_send_${kind}`,
    operation: "act",
    action: "resolve_send",
    target: "record",
    title: `Say whether a ${noun} reached the tax authority`,
    description: `Settles a send of a ${noun} that stayed unclear. \`answer\` "absent" lets it be sent again (a lookup that finds it wins over this answer); "present" needs the \`externalId\` the authority gave. Where the integration has a lookup, the id is checked by it. Refused while a send or a cancel runs.`,
    input: resolveInput,
    output: detail,
    // The lookup calls the authority: it runs before the transaction, outside any lock.
    prepare: (input, orgId) =>
      prepareResolution(
        { orgId, documentId: input.id, integration: input.integration },
        { inOrg, providerOf: getCountryProvider },
      ),
    handler: async (ctx, input, prepared) => {
      const { orgId } = ctx.principal;
      const userId = ctx.principal.userId ?? null;
      try {
        const done = await applyResolution(
          ctx.db,
          {
            orgId,
            kind,
            documentId: input.id,
            integration: input.integration,
            answer: input.answer,
            externalId: input.externalId,
            userId,
            now: ctx.now(),
          },
          prepared,
        );
        await recordDocumentActivity(ctx, {
          kind,
          id: input.id,
          type: ACTIVITY_TYPE.DOCUMENT_SUBMISSION_RESOLVED,
          payload: {
            integration: input.integration,
            answer: input.answer,
            stored: done.stored,
            verified: done.verified,
            externalId: done.externalId,
          },
        });
        // Only a MARK the lookup confirmed may start a cancel by itself.
        if (done.stored === "present" && done.verified && done.documentVoid) {
          await queueCancelIfSent(ctx.db, orgId, input.id, userId);
        }
        return await viewOf(ctx.db, orgId, input.id, kind);
      } catch (e) {
        throw translateSubmission(e);
      }
    },
  });
}

/** Asks again for the cancel of a void invoice whose copy at the authority may still be valid. */
function cancelAgainCap(surfaces: Capability["surfaces"]) {
  return defineCapability({
    entity: "invoice",
    effect: "write",
    risk: "R2",
    permission: "books.write",
    surfaces,
    name: "cancel_copy_invoice",
    operation: "act",
    action: "cancel_copy",
    target: "record",
    title: "Cancel the copy at the tax authority again",
    description:
      "Queues the cancel at the tax authority for a void invoice whose copy may still be valid (the notice valid_at_tax_authority or maybe_valid_at_tax_authority). Two calls queue one cancel.",
    input: idInput,
    output: detail,
    handler: async (ctx, { id }) => {
      const { orgId } = ctx.principal;
      try {
        await copiesToCancel(ctx.db, { orgId, documentId: id });
        if (!(await waiting(ctx.db, orgId, id, "cancel"))) {
          await enqueueInTx(ctx.db, orgId, QUEUE.SEND_DOCUMENT, {
            orgId,
            documentId: id,
            userId: ctx.principal.userId ?? null,
            task: "cancel",
          });
        }
        return await viewOf(ctx.db, orgId, id, "invoice");
      } catch (e) {
        throw translateSubmission(e);
      }
    },
  });
}

/**
 * The answer to an unclear send and the new cancel: offered where invoices
 * are, but on the web only, never to the assistant or a connected app.
 */
export function submissionCapabilities(surfaces: Capability["surfaces"]) {
  const web = surfaces.filter((s) => s === "web");
  return [
    resolveCap("invoice", web),
    resolveCap("credit_note", web),
    cancelAgainCap(web),
  ] as Capability[];
}
