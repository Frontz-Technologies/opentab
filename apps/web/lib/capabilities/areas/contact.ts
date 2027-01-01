import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts, payments, documents } from "@opentab/db/schema";
import {
  addContactTaxFields,
  canonicalTaxId,
  taxIdDisplay,
  contactTaxFieldsOf,
  saveTaxFields,
  type ContactTaxFields,
} from "@/lib/contacts";
import {
  CONTACT_NAME_MESSAGE,
  createContactSchema,
  hasContactName,
  updateContactSchema,
} from "@/lib/entities";
import {
  refreshCounterpartyCountry,
  lockPayments,
  lockPeriods,
} from "@/lib/books";
import { lookupCompany } from "@/lib/business-lookup";
import { createLogger } from "@/lib/logging";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, reasonError } from "../core/errors";
import { assertPeriodOpen, PeriodClosedError } from "@/lib/books";
import type { HandlerContext } from "../core/context";
import type { Facts } from "../core/diff";
import { isoDate, nullableText } from "./output";
import { getContact, searchContacts } from "./contact-search";

const log = createLogger("contacts");

const contactEntity = defineEntity({
  name: "contact",
  title: "Contact",
  description: "A customer or supplier.",
  singleton: false,
});

const contactOutput = z.object({
  id: z.uuid(),
  orgId: z.uuid(),
  type: z.enum(["client", "supplier", "both"]),
  classification: z.enum(["individual", "business", "government"]),
  company: nullableText,
  firstName: nullableText,
  lastName: nullableText,
  displayName: z.string(),
  email: nullableText,
  phone: nullableText,
  vatNumber: nullableText,
  vatValidated: z.boolean(),
  countryCode: nullableText,
  taxOffice: nullableText,
  arGemi: nullableText,
  addressLine1: nullableText,
  addressLine2: nullableText,
  city: nullableText,
  postalCode: nullableText,
  region: nullableText,
  defaultCurrency: nullableText,
  defaultLanguage: nullableText,
  defaultPaymentTerms: z.number().int().nullable(),
  notes: nullableText,
  importIdempotencyKey: nullableText,
  createdAt: isoDate,
  updatedAt: isoDate,
});

type ContactRow = typeof contacts.$inferSelect & ContactTaxFields;

function toOutput(row: ContactRow): z.input<typeof contactOutput> {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function computeDisplayName(
  company: string,
  firstName: string,
  lastName: string,
): string {
  if (company) return company;
  return [firstName, lastName].filter(Boolean).join(" ") || "Unnamed Contact";
}

const HIDDEN = new Set([
  "id",
  "orgId",
  "createdAt",
  "updatedAt",
  "importIdempotencyKey",
]);

/** The contact as the user sees it, locked; a record that names it can still be written. */
async function contactFacts(
  ctx: HandlerContext,
  id: string | undefined,
): Promise<Facts> {
  if (!id) return {};
  await lockPeriods(ctx.db, ctx.principal.orgId, "shared");
  const [row] = await ctx.db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.orgId, ctx.principal.orgId)))
    .for("no key update");
  if (!row) return {};
  const tax = await contactTaxFieldsOf(
    ctx.db,
    ctx.principal.orgId,
    id,
    row.countryCode,
  );
  return Object.fromEntries(
    Object.entries({ ...row, ...tax }).filter(([k]) => !HIDDEN.has(k)),
  ) as Facts;
}

type ContactFields = z.output<typeof createContactSchema>;

const TAX_ID_MESSAGE = "tax_id_unreadable";
const TAX_ID_TEXT =
  "The tax ID has a character that is not part of a tax ID. Use digits and Latin letters.";

const TAX_ID_TOO_LONG_MESSAGE = "tax_id_too_long";
const TAX_ID_TOO_LONG_TEXT =
  "The tax ID is too long: with its country prefix it must fit in 50 characters.";

/**
 * A tax ID that cannot be read is refused, not shortened to what could be
 * read; so is one whose text, with the prefix of its country, passes 50
 * characters, the room a document has for it.
 */
function assertReadableTaxId(
  vatNumber: string | undefined,
  country: string | null,
  orgCountry: string,
) {
  if (!vatNumber) return;
  const taxId = canonicalTaxId(vatNumber, country, orgCountry);
  const code = !taxId
    ? TAX_ID_MESSAGE
    : taxIdDisplay(taxId.number, taxId.country).length > 50
      ? TAX_ID_TOO_LONG_MESSAGE
      : null;
  if (code) {
    const text = code === TAX_ID_MESSAGE ? TAX_ID_TEXT : TAX_ID_TOO_LONG_TEXT;
    throw new CapabilityError("invalid_input", text, {
      issues: [{ path: "vatNumber", message: code }],
    });
  }
}

/** Empty form text is stored as null. */
const orNull = (v: string | undefined) => v || null;

/** The columns a form edits, from the checked fields. */
function columnsFor(data: ContactFields, orgCountry: string) {
  const detectedCountry = data.vatNumber
    ? canonicalTaxId(data.vatNumber, data.countryCode || null, orgCountry)
        ?.country
    : null;
  return {
    type: data.type,
    classification: data.classification,
    company: orNull(data.company),
    firstName: orNull(data.firstName),
    lastName: orNull(data.lastName),
    displayName: computeDisplayName(
      data.company,
      data.firstName,
      data.lastName,
    ),
    email: orNull(data.email),
    phone: orNull(data.phone),
    countryCode: detectedCountry || orNull(data.countryCode),
    addressLine1: orNull(data.addressLine1),
    addressLine2: orNull(data.addressLine2),
    city: orNull(data.city),
    postalCode: orNull(data.postalCode),
    region: orNull(data.region),
    defaultCurrency: orNull(data.defaultCurrency),
    defaultLanguage: orNull(data.defaultLanguage),
    defaultPaymentTerms: data.defaultPaymentTerms ?? null,
    notes: orNull(data.notes),
  };
}

type ContactPatch = z.output<typeof updateContactSchema>;

/** Empty text clears the column; a field left out stays undefined, so `set` skips it. */
const patchText = (v: string | undefined) =>
  v === undefined ? undefined : v || null;

/** Only the columns the caller sent. `displayName` comes from the merged contact. */
function patchFor(
  data: ContactPatch,
  displayName: string,
  orgCountry: string,
  storedCountry: string | null,
) {
  // A patch without a country keeps the stored one: a German contact stays German.
  const country =
    data.countryCode === undefined ? storedCountry : data.countryCode || null;
  const detectedCountry = data.vatNumber
    ? canonicalTaxId(data.vatNumber, country, orgCountry)?.country
    : null;
  return {
    type: data.type,
    classification: data.classification,
    company: patchText(data.company),
    firstName: patchText(data.firstName),
    lastName: patchText(data.lastName),
    displayName,
    email: patchText(data.email),
    phone: patchText(data.phone),
    countryCode: detectedCountry || patchText(data.countryCode),
    addressLine1: patchText(data.addressLine1),
    addressLine2: patchText(data.addressLine2),
    city: patchText(data.city),
    postalCode: patchText(data.postalCode),
    region: patchText(data.region),
    defaultCurrency: patchText(data.defaultCurrency),
    defaultLanguage: patchText(data.defaultLanguage),
    defaultPaymentTerms: data.defaultPaymentTerms,
    notes: patchText(data.notes),
  };
}

export const createContact = defineCapability({
  name: "create_contact",
  entity: "contact",
  operation: "create",
  effect: "write",
  title: "Create contact",
  description: "Creates a customer or supplier.",
  input: createContactSchema,
  output: contactOutput,
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  revalidate: () => ["/contacts"],
  facts: (ctx, _input, output) => contactFacts(ctx, output?.id),
  handler: async (ctx, data) => {
    assertReadableTaxId(
      data.vatNumber,
      data.countryCode || null,
      ctx.org.countryCode,
    );
    const columns = columnsFor(data, ctx.org.countryCode);
    const [created] = await ctx.db
      .insert(contacts)
      .values({ orgId: ctx.principal.orgId, ...columns })
      .returning({ id: contacts.id });
    await addContactTaxFields(
      ctx.db,
      ctx.principal.orgId,
      created.id,
      data,
      columns.countryCode,
    );
    const [row] = await ctx.db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.id, created.id),
          eq(contacts.orgId, ctx.principal.orgId),
        ),
      );
    const contact = {
      ...row,
      ...(await contactTaxFieldsOf(
        ctx.db,
        ctx.principal.orgId,
        row.id,
        row.countryCode,
      )),
    };
    log.info("contact created", {
      orgId: ctx.principal.orgId,
      contactId: contact.id,
      type: data.type,
      classification: data.classification,
    });
    return toOutput(contact);
  },
});

const updateContact = defineCapability({
  name: "update_contact",
  entity: "contact",
  operation: "update",
  effect: "write",
  title: "Update contact",
  description:
    "Changes a contact. Send only the fields to change; an empty text clears a field.",
  input: updateContactSchema.extend({ id: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  revalidate: (input) => ["/contacts", `/contacts/${input.id}`],
  facts: (ctx, input) => contactFacts(ctx, input.id),
  handler: async (ctx, { id, ...data }) => {
    const where = and(
      eq(contacts.id, id),
      eq(contacts.orgId, ctx.principal.orgId),
    );
    // Period lock, then the row: two patches cannot together leave the contact with no name.
    await lockPeriods(ctx.db, ctx.principal.orgId, "shared");
    const [current] = await ctx.db
      .select()
      .from(contacts)
      .where(where)
      .for("no key update");
    if (!current) throw new CapabilityError("not_found", "Contact not found");
    assertReadableTaxId(
      data.vatNumber,
      data.countryCode === undefined
        ? current.countryCode
        : data.countryCode || null,
      ctx.org.countryCode,
    );
    const merged = {
      company: data.company ?? current.company ?? "",
      firstName: data.firstName ?? current.firstName ?? "",
      lastName: data.lastName ?? current.lastName ?? "",
    };
    if (!hasContactName(merged)) {
      throw new CapabilityError("invalid_input", CONTACT_NAME_MESSAGE, {
        issues: [{ path: "company", message: CONTACT_NAME_MESSAGE }],
      });
    }
    const columns = patchFor(
      data,
      computeDisplayName(merged.company, merged.firstName, merged.lastName),
      ctx.org.countryCode,
      current.countryCode,
    );
    const [row] = await ctx.db
      .update(contacts)
      .set({ ...columns, updatedAt: ctx.now() })
      .where(where)
      .returning({ id: contacts.id, countryCode: contacts.countryCode });
    if (!row) throw new CapabilityError("not_found", "Contact not found");
    if (
      data.vatNumber !== undefined ||
      data.taxOffice !== undefined ||
      data.arGemi !== undefined ||
      data.countryCode !== undefined
    ) {
      await saveTaxFields(ctx.db, ctx.principal.orgId, id, data);
    }
    // Bills that took the old country from this contact follow it, in this transaction.
    await refreshCounterpartyCountry(ctx.db, {
      orgId: ctx.principal.orgId,
      contactId: id,
      oldCountry: current.countryCode,
      newCountry: row.countryCode,
    });
    log.info("contact updated", { orgId: ctx.principal.orgId, contactId: id });
    return { id: row.id };
  },
});

/** Deleting a contact clears the payer of its payments: none in a closed period may change. */
async function assertDeletable(ctx: HandlerContext, contactId: string) {
  const { orgId } = ctx.principal;
  const named = () =>
    ctx.db
      .select({ id: payments.id, paidOn: payments.paidOn })
      .from(payments)
      .where(and(eq(payments.orgId, orgId), eq(payments.contactId, contactId)));
  // Takes the period lock even with no payment; read again once it is held.
  await lockPayments(
    ctx.db,
    orgId,
    (await named()).map((p) => p.id),
  );
  try {
    await assertPeriodOpen(
      ctx.db,
      orgId,
      (await named()).map((p) => p.paidOn),
    );
  } catch (e) {
    if (!(e instanceof PeriodClosedError)) throw e;
    throw reasonError(
      "invalid_state",
      "A payment of this contact is in a closed period, so the contact cannot be deleted.",
      "contact_payment_period_closed",
    );
  }
  // Refused here: the foreign key check would wait on a document whose writer waits on the contact.
  const [doc] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.contactId, contactId)))
    .limit(1);
  if (doc) {
    throw reasonError(
      "invalid_state",
      "Documents name this contact, so it cannot be deleted.",
      "contact_has_documents",
    );
  }
}

const deleteContact = defineCapability({
  name: "delete_contact",
  entity: "contact",
  operation: "delete",
  effect: "write",
  title: "Delete contact",
  description: "Deletes a contact for good.",
  input: z.object({ id: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  // A hard delete cannot be undone, so it stays on the web.
  risk: "R3",
  permission: "books.write",
  surfaces: ["web"],
  revalidate: () => ["/contacts"],
  handler: async (ctx, { id }) => {
    await assertDeletable(ctx, id);
    const [row] = await ctx.db
      .delete(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.orgId, ctx.principal.orgId)))
      .returning({ id: contacts.id });
    if (!row) throw new CapabilityError("not_found", "Contact not found");
    log.info("contact deleted", { orgId: ctx.principal.orgId, contactId: id });
    return row;
  },
});

const lookupContactVat = defineCapability({
  name: "lookup_contact_vat",
  entity: "contact",
  operation: "act",
  action: "lookup_vat",
  target: "entity",
  effect: "read",
  title: "Look up a company by tax ID",
  description: "Finds company details for a VAT or tax number.",
  input: z.object({ vatNumber: z.string().trim().min(1).max(50) }),
  output: z.object({
    company: z.object({
      name: z.string(),
      address: z.string().optional(),
      city: z.string().optional(),
      postalCode: z.string().optional(),
      taxOffice: z.string().optional(),
      arGemi: z.string().optional(),
    }),
    sourceUsed: z.string().optional(),
  }),
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
  // The lookup calls outside services: no transaction may be open meanwhile.
  db: "none",
  handler: async (ctx, { vatNumber }) => {
    const cleaned = vatNumber.replace(/\s/g, "");
    const { result, sourceUsed } = await lookupCompany(
      cleaned,
      ctx.principal.orgId,
      ctx.org.countryCode,
    );
    if (!result) {
      throw new CapabilityError(
        "not_found",
        "No business found for this tax ID",
      );
    }
    return { company: result, sourceUsed: sourceUsed ?? undefined };
  },
});

export const contactArea = {
  entities: [contactEntity],
  capabilities: [
    createContact,
    updateContact,
    deleteContact,
    lookupContactVat,
    searchContacts,
    getContact,
  ],
};
