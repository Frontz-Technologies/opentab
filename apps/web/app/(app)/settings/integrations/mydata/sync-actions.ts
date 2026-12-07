"use server";

// Sync controls for the myDATA settings page. Every export is a public
// endpoint: each one checks the session, the owner or admin role and the
// organisation. None of them submits, cancels or issues an invoice.

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { enqueueMydataSync } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import {
  isSyncRunning,
  rescanHistory,
  setStartDate,
} from "@/lib/country/providers/gr/integrations/mydata";

const log = createLogger("mydata-sync-actions");

export type SyncActionResult =
  | { ok: true }
  | {
      ok: false;
      error: "forbidden" | "noCredentials" | "invalidDate" | "busy" | "running";
    };

const startDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The session org when the user may manage the sync and credentials exist. */
async function managerOrg(): Promise<
  { orgId: string } | { error: "forbidden" | "noCredentials" }
> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") {
    return { error: "forbidden" };
  }
  const [cred] = await db
    .select({ id: countryIntegrationCredentials.id })
    .from(countryIntegrationCredentials)
    .where(
      and(
        eq(countryIntegrationCredentials.orgId, session.org.id),
        eq(countryIntegrationCredentials.kind, "mydata"),
        eq(countryIntegrationCredentials.isActive, true),
      ),
    );
  return cred ? { orgId: session.org.id } : { error: "noCredentials" };
}

/** Queues a run. A second request while one waits or runs is dropped. */
export async function syncNow(): Promise<SyncActionResult> {
  const who = await managerOrg();
  if ("error" in who) return { ok: false, error: who.error };
  await enqueueMydataSync(who.orgId, "manual");
  log.info("sync requested", { orgId: who.orgId });
  revalidatePath("/settings/integrations/mydata");
  return { ok: true };
}

/**
 * Reads the history again from the start date, then queues a run. While a run
 * is going the request is refused: the queue would drop the new run, and the
 * reset would stop the one in progress.
 */
export async function rescan(): Promise<SyncActionResult> {
  const who = await managerOrg();
  if ("error" in who) return { ok: false, error: who.error };
  if (await isSyncRunning(who.orgId)) return { ok: false, error: "running" };
  const reset = await rescanHistory(who.orgId).catch(() => null);
  if (!reset) return { ok: false, error: "noCredentials" };
  if (!reset.ok) return { ok: false, error: "busy" };
  await enqueueMydataSync(who.orgId, "manual");
  log.info("history rescan requested", { orgId: who.orgId });
  revalidatePath("/settings/integrations/mydata");
  return { ok: true };
}

/** Saves the start date. It takes effect at the next run; nothing is queued. */
export async function saveStartDate(date: string): Promise<SyncActionResult> {
  const who = await managerOrg();
  if ("error" in who) return { ok: false, error: who.error };
  const parsed = startDateSchema.safeParse(date);
  if (!parsed.success) return { ok: false, error: "invalidDate" };
  const result = await setStartDate(who.orgId, parsed.data).catch(() => null);
  if (!result) return { ok: false, error: "noCredentials" };
  if (!result.ok) {
    return {
      ok: false,
      error: result.reason === "busy" ? "busy" : "invalidDate",
    };
  }
  revalidatePath("/settings/integrations/mydata");
  return { ok: true };
}
