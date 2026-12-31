import type { CapabilityResult } from "@/lib/capabilities";
import { quoteFormSchema, saleFormSchema } from "@/lib/entities";
import {
  saleErrorKey,
  saleFormRefusal,
  toQuoteInput,
  toSaleInput,
} from "@/lib/invoicing/client";

type Saved = { id: string; status: string; replayed: boolean };

/** What a save gives the screen: the document and whether its first content was kept, or the key of the text. */
export async function said(result: Promise<CapabilityResult<unknown>>) {
  const r = await result;
  if (!r.ok) return { ok: false as const, ...saleErrorKey(r.error) };
  const { id, status, replayed } = r.data as Saved;
  return {
    ok: true as const,
    id,
    ...(replayed && status !== "draft" && { firstContentKept: true as const }),
  };
}

type Action = (input: unknown) => Promise<CapabilityResult<unknown>>;

/** A save of the sale form as the browser does it: check, build the input, call the action. */
export const saleSave = (action: Action) => async (raw: unknown) => {
  const form = saleFormSchema.safeParse(raw);
  if (!form.success) {
    return { ok: false as const, ...saleFormRefusal(form.error.issues) };
  }
  return said(action(toSaleInput(form.data, "EUR")));
};

export const quoteSave = (action: Action) => async (raw: unknown) => {
  const form = quoteFormSchema.safeParse(raw);
  if (!form.success) {
    return { ok: false as const, ...saleFormRefusal(form.error.issues) };
  }
  return said(action(toQuoteInput(form.data, "EUR")));
};
