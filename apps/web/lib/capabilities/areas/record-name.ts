import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts, products } from "@opentab/db/schema";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";

/** A record's name as stored: nothing removed, nothing cut. Only the proposal card reads it, in a frame that shows hidden characters. */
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
    entity: z.enum(["contact", "product"]),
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
