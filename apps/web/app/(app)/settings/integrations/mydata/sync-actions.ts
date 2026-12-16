"use server";

// Sync controls for the myDATA settings page. Every export is a public
// endpoint: each one checks the session, the owner or admin role and the
// organisation. None of them submits, cancels or issues an invoice.

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { enqueueMydataSync, QueueUnavailableError } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { MYDATA_SETTINGS_PATH } from "./paths";
import {
  confirmMarkPaid,
  listBatchInvoices,
  listBulkBatches,
  previewMarkPaid,
  isSyncRunning,
  rescanHistory,
  setStartDate,
  type BatchInvoice,
  type MarkPaidPreview,
} from "@/lib/country/providers/gr/integrations/mydata";

const log = createLogger("mydata-sync-actions");

export type SyncActionResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "forbidden"
        | "noCredentials"
        | "invalidDate"
        | "busy"
        | "running"
        | "unavailable";
    };

const startDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The session org when the user may manage the sync and credentials exist. */
async function managerOrg(): Promise<
  | {
      orgId: string;
      session: NonNullable<Awaited<ReturnType<typeof getSession>>>;
    }
  | { error: "forbidden" | "noCredentials" }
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
  return cred ? { orgId: session.org.id, session } : { error: "noCredentials" };
}

/** Queues a run for the org; false when the queue (Redis) is unreachable. */
async function queueManualSync(orgId: string): Promise<boolean> {
  try {
    await enqueueMydataSync(orgId, "manual");
    return true;
  } catch (err) {
    if (err instanceof QueueUnavailableError) {
      log.warn("sync not queued: job queue unavailable", { orgId });
      return false;
    }
    throw err;
  }
}

/** Queues a run. A second request while one waits or runs is dropped. */
export async function syncNow(): Promise<SyncActionResult> {
  const who = await managerOrg();
  if ("error" in who) return { ok: false, error: who.error };
  if (!(await queueManualSync(who.orgId))) {
    return { ok: false, error: "unavailable" };
  }
  log.info("sync requested", { orgId: who.orgId });
  revalidatePath(MYDATA_SETTINGS_PATH);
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
  if (!(await queueManualSync(who.orgId))) {
    return { ok: false, error: "unavailable" };
  }
  log.info("history rescan requested", { orgId: who.orgId });
  revalidatePath(MYDATA_SETTINGS_PATH);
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
  revalidatePath(MYDATA_SETTINGS_PATH);
  return { ok: true };
}

export type MarkPaidError =
  | "forbidden"
  | "noCredentials"
  | "invalidDate"
  | "invalidInput"
  | "nothing";

export type MarkPaidPreviewResult =
  | { ok: true; preview: MarkPaidPreview }
  | { ok: false; error: MarkPaidError };

export type MarkPaidConfirmResult =
  | { ok: true; count: number }
  | { ok: false; error: MarkPaidError }
  | { ok: false; error: "changed"; preview: MarkPaidPreview };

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

/** The manager of a connected organisation, with today in their time zone. */
async function manager() {
  const who = await managerOrg();
  if ("error" in who) return who;
  const { timeZone } = await getToolContext(who.session);
  return {
    orgId: who.orgId,
    userId: who.session.user.id,
    today: todayInZone(new Date(), timeZone),
  };
}

/** Count and total of what marking everything before `date` would change. */
export async function previewMarkImportedPaid(
  date: string,
): Promise<MarkPaidPreviewResult> {
  const who = await manager();
  if ("error" in who) return { ok: false, error: who.error };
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
  if ("error" in who) return { ok: false, error: who.error };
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
    revalidatePath(MYDATA_SETTINGS_PATH);
    return { ok: true, count: result.count };
  }
  return result.status === "nothing"
    ? { ok: false, error: "nothing" }
    : { ok: false, error: "changed", preview: result.preview };
}

const batchPageSchema = z.object({
  batchId: z.string().uuid(),
  page: z.number().int().min(1).max(10_000),
});

/** One page of the invoices a batch marked as paid. Owner and admin only. */
export async function getBatchInvoices(
  input: unknown,
): Promise<
  | { ok: true; invoices: BatchInvoice[]; total: number }
  | { ok: false; error: "forbidden" | "invalidInput" }
> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") {
    return { ok: false, error: "forbidden" };
  }
  const parsed = batchPageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidInput" };
  const { batchId, page } = parsed.data;
  return {
    ok: true,
    ...(await listBatchInvoices(session.org.id, batchId, page)),
  };
}

/** The latest bulk changes of the organisation. Owner and admin only. */
export async function getRecentBulkBatches() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") return [];
  const batches = await listBulkBatches(session.org.id);
  return batches.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() }));
}
