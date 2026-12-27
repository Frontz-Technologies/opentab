"use server";

import { revalidatePath } from "next/cache";
import { contextForWeb, execute } from "@/lib/capabilities";
import { saleFormSchema } from "@/lib/entities";
import { saleErrorKey, toSaleInput } from "@/lib/invoicing";
import { authorizeSession } from "@/lib/permissions";

/** What the form gets back: the saved invoice, or the key of the text to show with the line and document it names. */
export type SaleFormResult =
  | { ok: true; id: string; firstContentKept?: true }
  | {
      ok: false;
      key: string;
      amount?: string;
      line?: number;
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
  if (!parsed.success) return refused("generic");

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
    const again = await execute(
      "update_invoice",
      { ...content, id, version },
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
