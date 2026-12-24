import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts, products } from "@opentab/db/schema";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";

/** The record kinds whose name a proposal card can show. */
export const NAMED_ENTITIES = ["contact", "product"] as const;

/**
 * The stored name of a record, as written: nothing removed, nothing cut. Only
 * the proposal card reads it (web only: the assistant is not offered it), and
 * it shows the name in a frame that makes hidden characters visible. The
 * model's reads clean names instead.
 */
const getRecordName = defineCapability({
  name: "get_record_name",
  entity: "proposal",
  operation: "act",
  action: "record_name",
  target: "record",
  effect: "read",
  title: "Get record name",
  description: "The stored name of a contact or product, for the card.",
  input: z.strictObject({
    entity: z.enum(NAMED_ENTITIES),
    id: z.uuid(),
  }),
  output: z.object({ name: z.string() }),
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
  handler: async (ctx, { entity, id }) => {
    const orgId = ctx.principal.orgId;
    const [row] =
      entity === "contact"
        ? await ctx.db
            .select({ name: contacts.displayName })
            .from(contacts)
            .where(and(eq(contacts.id, id), eq(contacts.orgId, orgId)))
        : await ctx.db
            .select({ name: products.name })
            .from(products)
            .where(and(eq(products.id, id), eq(products.orgId, orgId)));
    if (!row) throw new CapabilityError("not_found", "Record not found");
    return { name: row.name ?? "" };
  },
});

export const recordNameArea = { entities: [], capabilities: [getRecordName] };
