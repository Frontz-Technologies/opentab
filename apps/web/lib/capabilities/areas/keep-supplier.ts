import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { documents } from "@opentab/db/schema";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { ACTIVITY_TYPE, createContactSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";
import { createContact } from "./contact";
import { recordDocumentActivity } from "./documents/activity";
import { notFound, translate } from "./documents/errors";
import { saveEdit } from "./documents/save-edit";

/**
 * Makes a contact from the supplier an expense names and puts the expense on
 * it, in one transaction: a refused expense leaves no contact behind.
 */
export const keepExpenseSupplier = defineCapability({
  name: "keep_expense_supplier",
  entity: "contact",
  operation: "act",
  action: "keep_expense_supplier",
  target: "entity",
  effect: "write",
  title: "Keep the supplier of an expense",
  description:
    "Creates a contact from the supplier named on an expense and links it.",
  input: z.object({ documentId: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web"],
  revalidate: () => ["/contacts", "/expenses"],
  handler: async (ctx, { documentId }) => {
    const { orgId } = ctx.principal;
    // Locked, so that a second click waits and then finds the contact.
    const [expense] = await ctx.db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.id, documentId),
          isNull(documents.deletedAt),
        ),
      )
      .for("update");
    const kind = expense?.kind as Kind | undefined;
    if (!kind || !PURCHASE_KINDS.includes(kind)) throw notFound();
    if (expense.contactId || !expense.counterpartyName) {
      throw new CapabilityError(
        "conflict",
        "The expense has a supplier contact already, or names no supplier",
      );
    }
    // The stored name and tax ID, never the caller's.
    const contact = (await createContact.handler(
      ctx,
      createContactSchema.parse({
        type: "supplier",
        classification: "business",
        company: expense.counterpartyName,
        ...(expense.counterpartyTaxId && {
          vatNumber: expense.counterpartyTaxId,
        }),
      }),
      undefined as never,
    )) as { id: string };
    try {
      await saveEdit(
        ctx.db,
        kind,
        { orgId, documentId, changes: { contactId: contact.id } },
        {},
      );
    } catch (e) {
      throw translate(e, kind);
    }
    await recordDocumentActivity(ctx, {
      kind,
      id: documentId,
      type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
      payload: { fields: ["contactId"] },
    });
    return { id: contact.id };
  },
});
