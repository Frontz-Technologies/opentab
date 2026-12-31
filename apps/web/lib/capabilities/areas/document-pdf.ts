import { z } from "zod";
import { retryPdfFetch } from "@/lib/document-fetch";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";

const entity = defineEntity({
  name: "document_pdf",
  title: "PDF of a record",
  description: "The PDF fetched from the provider link of an imported record.",
  singleton: true,
});

const retry = defineCapability({
  name: "retry_document_pdf",
  entity: entity.name,
  operation: "act",
  action: "retry",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "settings.manage",
  surfaces: ["web"],
  title: "Fetch a PDF again",
  description: "Puts a failed PDF fetch back in the queue.",
  /** `documentId` is the id of the inbox item the PDF belongs to. */
  input: z.object({ documentId: z.uuid() }),
  output: z.object({ ok: z.literal(true) }),
  revalidate: () => ["/expenses"],
  handler: async (ctx, { documentId }) => {
    if (!(await retryPdfFetch(ctx.db, ctx.principal.orgId, documentId))) {
      throw new CapabilityError("not_found", "No failed PDF fetch found.");
    }
    return { ok: true as const };
  },
});

export const documentPdfArea = {
  entities: [entity],
  capabilities: [retry],
};
