import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { contacts, documents } from "@opentab/db/schema";
import {
  computeDocument,
  contentOf,
  KINDS,
  type ContentInput,
  type NewDocument,
} from "@/lib/books";
import {
  canonicalTaxId,
  isoCountry,
  lockedContactIdByTaxId,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import { prepareReceivedFromRow } from "@/lib/country";
import {
  bookRecordForSupplier,
  linkInboxItemToBill,
  OrgLockTimeoutError,
  planRecordWithoutSupplier,
  saveBillForInboxItem,
  type InboxBillResult,
} from "@/lib/inbox";
import {
  ACTIVITY_TYPE,
  createContactSchema,
  createDocumentSchema,
} from "@/lib/entities";
import type { HandlerContext } from "../core/context";
import { defineCapability } from "../core/define";
import { CapabilityError, reasonError } from "../core/errors";
import { createContact } from "./contact";
import { recordDocumentActivity } from "./documents/activity";
import { translate } from "./documents/errors";
import { kindOf } from "./documents/kind-of";
import { lookUpRate } from "./documents/rate";

const answer = z.object({
  /** booked: a bill has this purchase already, and nothing was written. */
  kind: z.enum([
    "saved",
    "booked",
    "changed",
    /** Another import holds the organisation's turn: try again. */
    "busy",
  ]),
  id: z.uuid().optional(),
  /** What the saved document is. */
  documentKind: z.enum(KINDS).optional(),
  /** The contact now owed, where a supplier was named. */
  supplier: z.string().optional(),
  /** The item itself is booked: no second bill of it is offered. */
  own: z.boolean().optional(),
  /** What the panel shows of the bill that has the purchase. */
  bill: z
    .object({
      number: z.string().nullable(),
      date: z.string(),
      total: z.string(),
      currency: z.string(),
    })
    .optional(),
});

const base = {
  entity: "bill",
  operation: "act",
  target: "entity",
  effect: "write",
  risk: "R1",
  permission: "books.write",
  surfaces: ["web"],
  output: answer,
  cause: ({ inboxItemId }: { inboxItemId: string }) => inboxItemId,
  // Only a saved answer wrote a document.
  audit: (_input: unknown, out: z.output<typeof answer>) => ({
    entityId: out.kind === "saved" ? out.id! : null,
    entity: out.documentKind,
  }),
  revalidate: () => [
    "/inbox",
    // Also the page of the bill a file goes to.
    { path: "/expenses", layout: true as const },
    "/dashboard",
  ],
} as const;

/**
 * The two writes of the expense form: a refresh after an answer that wrote
 * nothing would redirect away from the typed form of a closed item.
 */
const whenSaved = (_input: unknown, output: unknown) =>
  (output as { kind: string }).kind === "saved" ? base.revalidate() : [];

async function created(
  ctx: HandlerContext,
  result: InboxBillResult,
  supplier?: string,
) {
  const out = answered(result);
  if (out.kind === "booked") {
    const [bill] = await ctx.db
      .select({
        number: documents.number,
        date: documents.issueDate,
        total: documents.payableTotal,
        currency: documents.currencyCode,
      })
      .from(documents)
      .where(
        and(eq(documents.orgId, ctx.principal.orgId), eq(documents.id, out.id)),
      );
    return { ...out, bill };
  }
  if (out.kind === "saved") {
    await recordDocumentActivity(ctx, {
      kind: "bill",
      id: out.id,
      type: ACTIVITY_TYPE.DOCUMENT_CREATED,
      payload: {},
    });
    const documentKind = await kindOf(ctx, out.id);
    return { ...out, documentKind, ...(supplier && { supplier }) };
  }
  return out;
}

type Answer = InboxBillResult & {
  kind: "saved" | "booked" | "changed" | "busy";
};

/** The answers that are no error; what the inbox says no to is thrown. */
function answered(out: InboxBillResult): Answer {
  if (out.kind === "not_found") {
    throw new CapabilityError("not_found", "Not found");
  }
  if (
    out.kind === "ignored" ||
    out.kind === "file_gone" ||
    out.kind === "credit_note"
  ) {
    throw reasonError("invalid_state", "This cannot be booked", out.kind);
  }
  return out as Answer;
}

/** A turn that did not come is an answer, not an error. */
const busy = (e: unknown) => {
  if (e instanceof OrgLockTimeoutError) return { kind: "busy" as const };
  throw translate(e, "bill");
};

/** The gross total a bill would be booked with: what an existing one is compared by. */
function grossOf(
  header: { currencyCode: string; pricesIncludeTax?: boolean },
  content: Extract<ContentInput, { mode: "computed" }>,
) {
  return computeDocument({
    currency: header.currencyCode,
    pricesIncludeTax: header.pricesIncludeTax ?? false,
    documentTaxes: content.documentTaxes,
    lines: content.lines.map((l, i) => ({ ...l, position: i + 1 })),
  }).totals.taxInclusiveTotal;
}

export const createBillFromInbox = defineCapability({
  ...base,
  revalidate: whenSaved,
  name: "create_bill_from_inbox",
  action: "create_from_inbox",
  title: "Create a bill from a file in the inbox",
  description:
    "Books the bill a person typed for a file waiting in the inbox, links the file and takes the item off.",
  input: z
    .object({
      inboxItemId: z.uuid(),
      bill: createDocumentSchema("bill").optional(),
      /** For a file that is a credit note, in place of `bill`. */
      supplierCredit: createDocumentSchema("supplier_credit").optional(),
      /** The person saw the matching bill and books this one anyway. */
      isNew: z.boolean().optional(),
    })
    .refine((v) => !v.bill !== !v.supplierCredit, {
      path: ["bill"],
      message: "one_document",
    }),
  prepare: (input, orgId) => {
    const bill = (input.supplierCredit ?? input.bill) as BillInput;
    return lookUpRate(orgId, {
      currency: bill.currencyCode,
      rate: bill.exchangeRate ?? undefined,
      date: bill.issueDate,
    });
  },
  handler: async (ctx, input, rate) => {
    const { orgId } = ctx.principal;
    const {
      lines,
      attemptId,
      paidOn,
      amountsMode,
      credits,
      fileId,
      ...header
    } = (input.supplierCredit ?? input.bill) as BillInput;
    const kind = input.supplierCredit ? "supplier_credit" : "bill";
    if (!attemptId) {
      throw new CapabilityError("invalid_input", "attemptId is required");
    }
    // A typed bill is always computed: nothing is taken as recorded.
    const content = contentOf("computed", lines);
    try {
      const total = grossOf(header, content);
      if (!(Number(total) > 0)) {
        throw reasonError(
          "invalid_input",
          "The total is not above zero",
          "inbox_zero_total",
        );
      }
      const out = await saveBillForInboxItem(ctx.db, orgId, input.inboxItemId, {
        document: {
          ...header,
          orgId,
          kind,
          origin: "mailbox",
          exchangeRate: header.exchangeRate ?? rate?.rate,
          rateBase: rate?.base,
          content,
        },
        paidOn: paidOn ?? undefined,
        credits: (credits as Credit[] | undefined)?.map((c) => ({
          toDocumentId: c.documentId,
          amount: c.amount,
        })),
        total,
        attemptId,
        isNew: input.isNew,
      });
      return await created(ctx, out);
    } catch (e) {
      return busy(e);
    }
  },
});

interface Credit {
  documentId: string;
  amount?: string;
}

/** The parsed bill: the schema is per kind, so its type is stated here. */
interface BillInput extends Omit<
  NewDocument,
  "orgId" | "kind" | "origin" | "content" | "rateBase"
> {
  lines: Parameters<typeof contentOf>[1];
  attemptId?: string;
  paidOn?: string | null;
  amountsMode?: "computed" | "recorded";
  credits?: unknown;
  fileId?: string;
}

export const linkInboxFile = defineCapability({
  ...base,
  revalidate: whenSaved,
  name: "link_inbox_file",
  action: "link_inbox_file",
  title: "Add an inbox file to a bill",
  description:
    "Puts the file of an inbox item on a bill that has the purchase already. Nothing is booked or paid.",
  input: z.object({ inboxItemId: z.uuid(), billId: z.uuid() }),
  handler: async (ctx, { inboxItemId, billId }) => {
    try {
      const { orgId } = ctx.principal;
      const out = answered(
        await linkInboxItemToBill(ctx.db, orgId, inboxItemId, billId),
      );
      return out.kind === "saved"
        ? { ...out, documentKind: await kindOf(ctx, out.id) }
        : out;
    } catch (e) {
      return busy(e);
    }
  },
});

const supplierInput = z
  .object({
    inboxItemId: z.uuid(),
    /** A contact of the organisation; else the supplier typed below. */
    contactId: z.uuid().optional(),
    name: z.string().trim().max(255).optional(),
    taxId: z.string().trim().max(50).optional(),
    /** ISO code; EL is read as GR. */
    country: z
      .string()
      .refine((c) => isoCountry(c) !== null, "unreadable_country")
      .optional(),
    isNew: z.boolean().optional(),
  })
  .refine((v) => v.contactId || v.name, {
    path: ["name"],
    message: "supplier_required",
  });

const namedAs = (orgId: string, name: string) =>
  and(
    eq(contacts.orgId, orgId),
    sql`lower(btrim(${contacts.displayName})) = lower(btrim(${name}))`,
  );

/**
 * The oldest contact of exactly this name, but for case and outer spaces. With
 * a country typed: one of that country, else one with no country.
 */
async function contactIdByName(
  ctx: HandlerContext,
  name: string,
  country: string | null,
) {
  const [row] = await ctx.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        namedAs(ctx.principal.orgId, name),
        country
          ? or(isNull(contacts.countryCode), eq(contacts.countryCode, country))
          : undefined,
      ),
    )
    .orderBy(
      sql`${contacts.countryCode} is null`,
      asc(contacts.createdAt),
      asc(contacts.id),
    )
    .limit(1);
  return row?.id;
}

/** The name, with what tells it apart when another contact has it too. */
async function toldApart(
  ctx: HandlerContext,
  supplier: { name: string; country: string | null; taxId: string | null },
) {
  const namesakes = await ctx.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(namedAs(ctx.principal.orgId, supplier.name))
    .limit(2);
  const marks = [supplier.country, supplier.taxId].filter(Boolean).join(", ");
  return namesakes.length > 1 && marks
    ? `${supplier.name} (${marks})`
    : supplier.name;
}

/** The contact to owe: the one chosen, else the one with this tax ID or, with none typed, this name; else a new one. */
async function contactFor(
  ctx: HandlerContext,
  input: z.output<typeof supplierInput>,
) {
  const { orgId } = ctx.principal;
  const orgCountry = ctx.org.countryCode;
  let id = input.contactId;
  if (!id) {
    const canon = input.taxId
      ? canonicalTaxId(input.taxId, isoCountry(input.country), orgCountry)
      : null;
    if (input.taxId && !canon) {
      throw reasonError(
        "invalid_input",
        "Unreadable tax ID",
        "unreadable_tax_id",
      );
    }
    const country =
      isoCountry(input.country) ?? canon?.country ?? orgCountry ?? null;
    id = input.taxId
      ? await lockedContactIdByTaxId(
          ctx.db,
          orgId,
          input.taxId,
          orgCountry,
          country,
        )
      : await contactIdByName(ctx, input.name!, isoCountry(input.country));
    id ??= (
      (await createContact.handler(
        ctx,
        createContactSchema.parse({
          type: "supplier",
          classification: "business",
          company: input.name,
          ...(input.taxId && { vatNumber: input.taxId }),
          ...(country && { countryCode: country }),
        }),
        undefined as never,
      )) as { id: string }
    ).id;
  }
  const [row] = await selectContactsWithVat(ctx.db, orgCountry, {
    id: contacts.id,
    displayName: contacts.displayName,
    countryCode: contacts.countryCode,
  })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, id)))
    .then((rows) => rows.map(withVatNumber));
  if (!row) throw new CapabilityError("not_found", "Contact not found");
  return {
    contactId: row.id,
    name: row.displayName,
    taxId: row.vatNumber || null,
    country: row.countryCode,
  };
}

export const nameRecordSupplier = defineCapability({
  ...base,
  name: "name_record_supplier",
  action: "name_supplier",
  title: "Name the supplier of a record",
  description:
    "For an inbox record that names nobody to owe: takes or makes the supplier contact, books the bill and links the record.",
  input: supplierInput,
  prepare: (input, orgId) =>
    planRecordWithoutSupplier(orgId, input.inboxItemId, prepareReceivedFromRow),
  handler: async (ctx, input, plan) => {
    if (plan && "refused" in plan) {
      throw reasonError(
        "invalid_state",
        "The record cannot be booked",
        plan.refused,
      );
    }
    let owed: string | undefined;
    try {
      const out = await bookRecordForSupplier(
        ctx.db,
        ctx.principal.orgId,
        input.inboxItemId,
        {
          plan: plan ?? null,
          supplier: async () => {
            const supplier = await contactFor(ctx, input);
            owed = await toldApart(ctx, supplier);
            return supplier;
          },
          isNew: input.isNew,
        },
      );
      if (out.kind === "cancelled_at_source") {
        throw reasonError(
          "invalid_state",
          "The record cannot be booked",
          out.kind,
        );
      }
      return await created(ctx, out, owed);
    } catch (e) {
      return busy(e);
    }
  },
});
