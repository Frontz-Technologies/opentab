"use server";

import { revalidatePath } from "next/cache";
import { defaultDueDate } from "@/lib/books";
import { contextForWeb, execute } from "@/lib/capabilities";
import { saleFormSchema } from "@/lib/entities";
import { saleErrorKey, saleFormRefusal, toSaleInput } from "@/lib/invoicing";
import { authorizeSession } from "@/lib/permissions";
import { inOrg } from "@/lib/tenancy";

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
      code?: string;
    };

const refused = (key: string): SaleFormResult => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

/**
 * One save of the open form. The form's `attemptId` makes a repeat give the
 * first document: a draft is then brought to what the form holds now (one
 * draft, never two); a document that is already issued is left as issued and
 * the form says so, so no second number is used.
 */
async function save(raw: unknown, publish: boolean): Promise<SaleFormResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const parsed = saleFormSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, ...saleFormRefusal(parsed.error.issues) };
  }

  const input = toSaleInput(parsed.data, session.org.defaultCurrency);
  const ctx = await contextForWeb();
  const made = await execute(
    publish ? "create_issued_invoice" : "create_invoice",
    input,
    ctx,
  );
  if (!made.ok) return { ok: false, ...saleErrorKey(made.error) };
  const { id, status, version } = made.data;
  const replayed = "replayed" in made.data && made.data.replayed === true;

  if (replayed && !publish && status === "draft") {
    const { attemptId: _attempt, ...content } = input;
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
    const again = await execute(
      "update_invoice",
      { ...content, dueDate: dueDate ?? null, id, version },
      ctx,
    );
    if (!again.ok) return { ok: false, ...saleErrorKey(again.error) };
  }
  revalidatePath("/invoices");
  return {
    ok: true,
    id,
    ...(replayed && status !== "draft" && { firstContentKept: true as const }),
  };
}

export async function createSaleDraft(raw: unknown) {
  return save(raw, false);
}

export async function createAndPublishSale(raw: unknown) {
  return save(raw, true);
}
