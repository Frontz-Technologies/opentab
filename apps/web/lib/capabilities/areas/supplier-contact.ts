import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts } from "@opentab/db/schema";
import {
  canonicalTaxId,
  contactIdsByTaxId,
  lockedContactIdByTaxId,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import { createContactSchema, quickCreateSupplierSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import type { HandlerContext } from "../core/context";
import { createContact } from "./contact";

/** A contact as the supplier field of the expense form shows it. */
const supplierOption = z.object({
  id: z.uuid(),
  displayName: z.string(),
  company: z.string().nullable(),
  type: z.string(),
  vatNumber: z.string().nullable(),
  /** The form takes this currency when the contact is picked by its tax ID. */
  defaultCurrency: z.string().nullable(),
});

async function optionOf(ctx: HandlerContext, id: string) {
  const [option] = await selectContactsWithVat(ctx.db, ctx.org.countryCode, {
    id: contacts.id,
    displayName: contacts.displayName,
    company: contacts.company,
    type: contacts.type,
    defaultCurrency: contacts.defaultCurrency,
  })
    .where(and(eq(contacts.orgId, ctx.principal.orgId), eq(contacts.id, id)))
    .then((rows) => rows.map(withVatNumber));
  return option;
}

const base = {
  entity: "contact",
  operation: "act",
  target: "entity",
  permission: "books.write",
  surfaces: ["web"],
} as const;

export const addSupplierContact = defineCapability({
  ...base,
  name: "add_supplier_contact",
  action: "add_supplier",
  effect: "write",
  risk: "R1",
  title: "Add a supplier from an expense",
  description:
    "Creates a supplier contact, or returns the one that has the tax ID already.",
  input: quickCreateSupplierSchema.strict(),
  output: supplierOption,
  auditId: (_input, output) => (output as { id: string }).id,
  revalidate: () => ["/contacts"],
  handler: async (ctx, input) => {
    const { countryCode } = ctx.org;
    const taxId = input.supplierVat.trim();
    const country =
      (taxId && canonicalTaxId(taxId, null, countryCode)?.country) ||
      countryCode;
    // Locked, so that a second add of the same tax ID waits and finds the first.
    const existing = taxId
      ? await lockedContactIdByTaxId(
          ctx.db,
          ctx.principal.orgId,
          taxId,
          countryCode,
          country,
        )
      : undefined;
    if (existing) return optionOf(ctx, existing);
    const made = (await createContact.handler(
      ctx,
      createContactSchema.parse({
        type: "supplier",
        classification: "business",
        company: input.supplierName,
        countryCode: country,
        addressLine1: input.address?.trim(),
        city: input.city?.trim(),
        postalCode: input.postalCode?.trim(),
        taxOffice: input.taxOffice,
        ...(taxId && { vatNumber: taxId }),
      }),
      undefined as never,
    )) as { id: string };
    return optionOf(ctx, made.id);
  },
});

export const findContactByTaxId = defineCapability({
  ...base,
  name: "find_contact_by_tax_id",
  action: "find_by_tax_id",
  effect: "read",
  risk: "R0",
  title: "Find the contact with a tax ID",
  description: "The oldest contact that has this tax ID, or none.",
  input: z.strictObject({ taxId: z.string().max(50) }),
  output: z.object({ contact: supplierOption.nullable() }),
  handler: async (ctx, { taxId }) => {
    const [id] = await contactIdsByTaxId(
      ctx.db,
      ctx.principal.orgId,
      taxId,
      ctx.org.countryCode,
    );
    return { contact: id ? await optionOf(ctx, id) : null };
  },
});
