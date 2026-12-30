import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { documents } from "@opentab/db/schema";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { lockedContactIdByTaxId } from "@/lib/contacts";
import { ACTIVITY_TYPE, createContactSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";
import { createContact } from "./contact";
import { recordDocumentActivity } from "./documents/activity";
import { notFound, translate } from "./documents/errors";
import { saveEdit } from "./documents/save-edit";

/**
 * Puts an expense on a contact for the supplier it names (the one with its tax
 * ID, else a new one), in one transaction: a refused expense leaves no contact behind.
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
    "Links the supplier named on an expense to its contact, creating one if needed.",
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
    // A contact made for this tax ID since the expense was saved is the one
    // to link. The lock is the one every maker of contacts by tax ID takes.
    const existing = expense.counterpartyTaxId
      ? await lockedContactIdByTaxId(
          ctx.db,
          orgId,
          expense.counterpartyTaxId,
          ctx.org.countryCode,
          expense.counterpartyCountry,
        )
      : undefined;
    const contact = existing
      ? { id: existing }
      : // The stored name and tax ID, never the caller's.
        ((await createContact.handler(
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
        )) as { id: string });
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
