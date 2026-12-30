"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contacts } from "@opentab/db/schema";
import { contextForWeb, execute } from "@/lib/capabilities";
import {
  addContactTaxFields,
  canonicalTaxId,
  contactIdsByTaxId,
  lockedContactIdByTaxId,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import { quickCreateSupplierSchema } from "@/lib/entities";
import { authorizeSession, FORBIDDEN } from "@/lib/permissions";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { lookupVat as lookupVatAction } from "../contacts/actions";
import { loadBill } from "./[id]/bill-load";

type Result = { ok: true } | { ok: false; key: string; code?: string };

/** The error code of a quick create whose tax ID cannot be read; the dialog translates it. */
const UNREADABLE_TAX_ID = "unreadable_tax_id";
const INPUT_TOO_LONG = "input_too_long";

const failed = (key: string): Result => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

/**
 * Keeps the named supplier of an expense as a contact and puts the expense on
 * it. The name and the tax ID are the stored ones, never the caller's.
 */
export async function saveSupplierContact(raw: unknown): Promise<Result> {
  if (!(await authorizeSession("books.write"))) return failed("noPermission");
  const parsed = z.strictObject({ documentId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return failed("generic");
  const bill = await loadBill(parsed.data.documentId);
  if (!bill || bill.contactId || !bill.counterpartyName) {
    return failed("generic");
  }
  const ctx = await contextForWeb();
  const made = await execute(
    "create_contact",
    {
      type: "supplier",
      classification: "business",
      company: bill.counterpartyName,
      ...(bill.counterpartyTaxId && { vatNumber: bill.counterpartyTaxId }),
    },
    ctx,
  );
  if (!made.ok) {
    return failed(made.error.code === "invalid_input" ? "taxId" : "generic");
  }
  const saved = await execute(
    `update_${bill.kind as "bill" | "supplier_credit"}`,
    { id: bill.id, contactId: made.data.id },
    ctx,
  );
  if (!saved.ok) return failed("generic");
  revalidatePath("/expenses");
  revalidatePath(`/expenses/${bill.id}`);
  revalidatePath("/contacts");
  return { ok: true };
}

export async function lookupVat(vatNumber: string) {
  return lookupVatAction(vatNumber);
}

/** The saved contact with this tax ID, for the supplier field of the expense form. */
export async function findContactByVat(vatNumber: string) {
  const cleaned = vatNumber.trim().replace(/\s/g, "").toUpperCase();
  if (!cleaned) return null;

  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  const row = await inOrg({ orgId, userId: session.user.id }, async (db) => {
    const [id] = await contactIdsByTaxId(
      db,
      orgId,
      cleaned,
      session.org.countryCode,
    );
    if (!id) return null;

    // Narrow projection for the form consumer; defaultCurrency drives the
    // currency-sync side-effect on auto-promote.
    const [found] = await selectContactsWithVat(db, session.org.countryCode, {
      id: contacts.id,
      displayName: contacts.displayName,
      company: contacts.company,
      type: contacts.type,
      defaultCurrency: contacts.defaultCurrency,
    })
      .where(and(eq(contacts.orgId, orgId), eq(contacts.id, id)))
      .limit(1)
      .then((rows) => rows.map(withVatNumber));
    return found;
  });

  return row ?? null;
}

/** The bounded input of a quick create with its tax ID read once, or the reason it is refused. */
function readSupplierInput(raw: unknown, orgCountry: string | null) {
  const parsed = quickCreateSupplierSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.supplierName.trim()) {
    if (parsed.success) return { error: "Name is required" };
    const tooLong = parsed.error.issues.some((i) => i.code === "too_big");
    return { error: tooLong ? INPUT_TOO_LONG : "invalid_input" };
  }
  const input = parsed.data;
  const stated = input.supplierVat.trim();
  const canon = stated ? canonicalTaxId(stated, null, orgCountry) : null;
  // Text that is no tax ID is refused, never saved without it.
  if (stated && !canon) return { error: UNREADABLE_TAX_ID };
  return { input, stated, canon };
}

export async function createSupplierContact(raw: unknown) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;
  const orgCountry = session.org.countryCode;
  const read = readSupplierInput(raw, orgCountry);
  if ("error" in read) return { success: false as const, error: read.error };
  const { input, stated: cleanedVat, canon } = read;
  const country = canon?.country || orgCountry || null;

  const trimmedName = input.supplierName.trim();
  // One transaction per tax ID: the lock makes a second quick create of the
  // same number wait, then find the contact the first one made.
  const tenant = { orgId, userId: session.user.id };
  const contact = await inOrg(tenant, async (tx) => {
    if (cleanedVat) {
      const id = await lockedContactIdByTaxId(
        tx,
        orgId,
        cleanedVat,
        orgCountry,
        country,
      );
      if (id) return { existing: true as const, id };
    }
    const [created] = await tx
      .insert(contacts)
      .values({
        orgId,
        type: "supplier",
        classification: "business",
        displayName: trimmedName,
        company: trimmedName,
        countryCode: country,
        addressLine1: input.address?.trim() || null,
        city: input.city?.trim() || null,
        postalCode: input.postalCode?.trim() || null,
      })
      .returning({ id: contacts.id });
    await addContactTaxFields(
      tx,
      orgId,
      created.id,
      { vatNumber: cleanedVat, taxOffice: input.taxOffice },
      country,
    );
    return { existing: false as const, id: created.id };
  });
  const [row] = await inOrg(tenant, (db) =>
    selectContactsWithVat(db, orgCountry, {
      id: contacts.id,
      displayName: contacts.displayName,
      company: contacts.company,
      type: contacts.type,
    })
      .where(and(eq(contacts.id, contact.id), eq(contacts.orgId, orgId)))
      .then((rows) => rows.map(withVatNumber)),
  );
  if (contact.existing) return { success: true as const, contact: row };

  revalidatePath("/contacts");

  return { success: true as const, contact: row };
}
