/** What a background job writes to the books; `job` is the only surface. */
import { z } from "zod";
import { FileGoneError, KINDS } from "@/lib/books";
import { attachSourceFile, OrgLockTimeoutError } from "@/lib/inbox";
import { defineCapability } from "../core/define";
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
