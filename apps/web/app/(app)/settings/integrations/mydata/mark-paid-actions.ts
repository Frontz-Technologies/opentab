"use server";

// Bulk "mark imported invoices as paid". Every export is a public endpoint:
// each one checks the session and the owner or admin role, and parses its
// input. Nothing here submits, cancels or issues an invoice.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { eq } from "drizzle-orm";
import { users } from "@opentab/db/schema";
import { todayInZone } from "@/lib/tool-catalogue";
import {
  confirmMarkPaid,
  previewMarkPaid,
  type MarkPaidPreview,
} from "@/lib/country/providers/gr/integrations/mydata";

export type MarkPaidActionResult =
  | { ok: true; preview: MarkPaidPreview }
  | { ok: false; error: "forbidden" | "invalidDate" | "invalidInput" }
  | { ok: false; error: "nothing" }
  | { ok: false; error: "changed"; preview: MarkPaidPreview };

export type MarkPaidConfirmResult =
  | { ok: true; count: number }
  | Exclude<MarkPaidActionResult, { ok: true }>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const confirmSchema = z.object({
  date: isoDate,
  count: z.number().int().positive(),
  total: z.string().regex(/^\d{1,12}\.\d{2}$/),
});

/** A real calendar date that is not after today in the user's time zone. */
function validCutoff(value: string, today: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value &&
    value <= today
  );
}

async function manager() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") return null;
  const [row] = await db
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, session.user.id));
  return {
    orgId: session.org.id,
    userId: session.user.id,
    today: todayInZone(new Date(), row?.timezone ?? "UTC"),
  };
}

/** Count and total of what marking everything before `date` would change. */
export async function previewMarkImportedPaid(
  date: string,
): Promise<MarkPaidActionResult> {
  const who = await manager();
  if (!who) return { ok: false, error: "forbidden" };
  if (!isoDate.safeParse(date).success || !validCutoff(date, who.today)) {
    return { ok: false, error: "invalidDate" };
  }
  return { ok: true, preview: await previewMarkPaid(who.orgId, date) };
}

/** Marks what the user previewed; if the set changed, writes nothing. */
export async function confirmMarkImportedPaid(
  input: unknown,
): Promise<MarkPaidConfirmResult> {
  const who = await manager();
  if (!who) return { ok: false, error: "forbidden" };
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidInput" };
  const { date, count, total } = parsed.data;
  if (!validCutoff(date, who.today)) return { ok: false, error: "invalidDate" };

  const result = await confirmMarkPaid(who.orgId, who.userId, date, {
    count,
    total,
  });
  if (result.status === "done") {
    revalidatePath("/invoices");
    revalidatePath("/dashboard");
    return { ok: true, count: result.count };
  }
  return result.status === "nothing"
    ? { ok: false, error: "nothing" }
    : { ok: false, error: "changed", preview: result.preview };
}
