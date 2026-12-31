"use server";

import { revalidatePath } from "next/cache";
import { defaultDueDate } from "@/lib/books";
import {
  contextForWeb,
  execute,
  type ExecutionContext,
} from "@/lib/capabilities";
import {
  creditFormSchema,
  quoteFormSchema,
  saleFormSchema,
} from "@/lib/entities";
import {
  saleFormRefusal,
  toCreditInput,
  toQuoteInput,
  toSaleInput,
} from "@/lib/invoicing/client";
import { authorizeSession } from "@/lib/permissions";
import { inOrg } from "@/lib/tenancy";
import { saleRefusal } from "./sale-refusal";
import { SALE_SCREENS, type SaleKind } from "./sale-screen";

/** What the form gets back: the saved invoice, or the key of the text to show with the line, field and document it names. */
export type SaleFormResult =
  | { ok: true; id: string; firstContentKept?: true }
  | {
      ok: false;
      key: string;
      amount?: string;
      line?: number;
      field?: string;
      documentId?: string;
      start?: string;
      end?: string;
      code?: string;
    };

const refused = (key: string): SaleFormResult => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

/** The capability input the form's values become: the capability checks it again. */
type SaleInput = Record<string, unknown> & {
  attemptId?: string;
  issueDate: string;
};

type CreateName =
  | "create_invoice"
  | "create_issued_invoice"
  | "create_credit_note"
  | "create_issued_credit_note"
  | "create_quote";
type UpdateName = "update_invoice" | "update_credit_note" | "update_quote";

const CREATE_NAMES: Record<
  SaleKind,
  { draft: CreateName; issued: CreateName }
> = {
  invoice: { draft: "create_invoice", issued: "create_issued_invoice" },
  credit_note: {
    draft: "create_credit_note",
    issued: "create_issued_credit_note",
  },
  quote: { draft: "create_quote", issued: "create_quote" },
};
const UPDATE_NAMES: Record<SaleKind, UpdateName> = {
  invoice: "update_invoice",
  credit_note: "update_credit_note",
  quote: "update_quote",
};

/**
 * One save of the open form. The form's `attemptId` makes a repeat give the
 * first document: a draft is then brought to what the form holds now (one
 * draft, never two); a document that is already issued is left as issued and
 * the form says so, so no second number is used.
 */
async function saveSale(
  kind: SaleKind,
  input: SaleInput,
  publish: boolean,
  ctx: ExecutionContext,
): Promise<SaleFormResult> {
  const names = CREATE_NAMES[kind];
  const made = await execute(publish ? names.issued : names.draft, input, ctx);
  if (!made.ok) return { ok: false, ...(await saleRefusal(made.error)) };
  const { id, status, version } = made.data;
  const replayed = "replayed" in made.data && made.data.replayed === true;

  if (replayed && !publish && status === "draft") {
    const { attemptId: _attempt, ...content } = input;
    let update: Record<string, unknown>;
    if (kind === "invoice") {
      // An update keeps an absent due date; the form means the client's terms.
      // The read runs outside any command scope, so it opens one of its own.
      const dueDate = await inOrg(
        { orgId: ctx.principal.orgId },
        (tx) =>
          defaultDueDate(tx, {
            ...content,
            orgId: ctx.principal.orgId,
            kind: "invoice",
            origin: "manual",
            issuer: "opentab",
          }),
        { base: ctx.db },
      );
      update = { ...content, dueDate: dueDate ?? null, id, version };
    } else {
      update = { ...content, id, version };
    }
    const again = await execute(UPDATE_NAMES[kind], update, ctx);
    if (!again.ok) return { ok: false, ...(await saleRefusal(again.error)) };
  }
  const kept = replayed && status !== "draft";
  // Nothing changed when the first content stands: the open page keeps its notice.
  if (!kept) {
    if (kind === "credit_note") {
      revalidatePath("/credit-notes", "layout");
      revalidatePath("/invoices", "layout");
    } else {
      revalidatePath(SALE_SCREENS[kind].path);
    }
  }
  return {
    ok: true,
    id,
    ...(kept && { firstContentKept: true as const }),
  };
}

async function save(raw: unknown, publish: boolean): Promise<SaleFormResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const parsed = saleFormSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, ...saleFormRefusal(parsed.error.issues) };
  }

  const input = toSaleInput(parsed.data, session.org.defaultCurrency);
  const ctx = await contextForWeb();
  return saveSale("invoice", input, publish, ctx);
}

export async function createSaleDraft(raw: unknown) {
  return save(raw, false);
}

export async function createAndPublishSale(raw: unknown) {
  return save(raw, true);
}

/** A new quote draft. A quote never is issued, so there is no publish twin. */
export async function createQuote(raw: unknown): Promise<SaleFormResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const parsed = quoteFormSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, ...saleFormRefusal(parsed.error.issues) };
  }

  const input = toQuoteInput(parsed.data, session.org.defaultCurrency);
  const ctx = await contextForWeb();
  return saveSale("quote", input, false, ctx);
}

/** A new credit note: read the invoice it copies, then save through the same path as a sale. The cap and the status of the invoice are left to lib/books. */
async function saveCredit(
  raw: unknown,
  publish: boolean,
): Promise<SaleFormResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const parsed = creditFormSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, ...saleFormRefusal(parsed.error.issues) };
  }

  const ctx = await contextForWeb();
  const read = await execute("get_invoice", { id: parsed.data.invoiceId }, ctx);
  if (!read.ok) return { ok: false, ...(await saleRefusal(read.error)) };
  if (read.data.deletedAt) return { ok: false, key: "notFound" };
  if (!read.data.contactId) return { ok: false, key: "referenceGone" };

  const input = toCreditInput(
    parsed.data,
    {
      invoiceId: read.data.id,
      contactId: read.data.contactId,
      currencyCode: read.data.currencyCode,
      exchangeRate: read.data.exchangeRate,
      pricesIncludeTax: read.data.pricesIncludeTax,
    },
    session.org.defaultCurrency,
  );
  return saveSale("credit_note", input, publish, ctx);
}

export async function createCreditDraft(raw: unknown) {
  return saveCredit(raw, false);
}

export async function createAndPublishCredit(raw: unknown) {
  return saveCredit(raw, true);
}
