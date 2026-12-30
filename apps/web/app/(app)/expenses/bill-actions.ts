"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contextForWeb, execute } from "@/lib/capabilities";
import { billFormSchema, type BillFormValues } from "@/lib/entities";
import {
  saleErrorKey,
  saleFormRefusal,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "@/lib/invoicing";
import { authorizeSession } from "@/lib/permissions";

/** What the expense form gets back: the saved document, or the key of the text to show. */
export type BillSaveResult =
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

const editSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["bill", "supplier_credit"]),
  version: z.string().regex(/^\d{1,16}$/),
  /** The values the form opened with: only what differs from them is sent. */
  opened: z.unknown(),
});

const refused = (key: string): BillSaveResult => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

function read(
  raw: unknown,
): { values: BillFormValues } | { refusal: BillSaveResult } {
  const parsed = billFormSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      refusal: { ok: false, ...saleFormRefusal(parsed.error.issues) },
    };
  }
  // The total on the paper is only checked here: the capabilities never see it.
  if (!statedTotalFits(parsed.data)) {
    return {
      refusal: { ok: false, key: "statedTotal", field: "totalAsPrinted" },
    };
  }
  return { values: parsed.data };
}

function refresh(id: string) {
  revalidatePath("/expenses");
  revalidatePath(`/expenses/${id}`);
  revalidatePath("/inbox");
}

/** A new bill; a repeat of the same open form answers with the first one and says its content was kept. */
export async function createBillAction(raw: unknown): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  const input = toBillInput(form.values, session.org.defaultCurrency);
  const made = await execute("create_bill", input, await contextForWeb());
  if (!made.ok) return { ok: false, ...saleErrorKey(made.error) };
  const { id } = made.data;
  const replayed = "replayed" in made.data && made.data.replayed === true;
  refresh(id);
  return { ok: true, id, ...(replayed && { firstContentKept: true as const }) };
}

/** An edit of a bill or a supplier credit: only the changed fields are sent. */
export async function updateBillAction(
  raw: unknown,
  rawEdit: unknown,
): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const edit = editSchema.safeParse(rawEdit);
  if (!edit.success) return refused("generic");
  const opened = billFormSchema.safeParse(edit.data.opened);
  if (!opened.success) return refused("generic");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  const { id, kind, version } = edit.data;
  const changes = toBillChanges(
    form.values,
    opened.data,
    session.org.defaultCurrency,
  );
  if (!changes) return { ok: true, id };
  const saved = await execute(
    `update_${kind}`,
    { ...changes, id, version },
    await contextForWeb(),
  );
  if (!saved.ok) return { ok: false, ...saleErrorKey(saved.error) };
  refresh(id);
  return { ok: true, id };
}
