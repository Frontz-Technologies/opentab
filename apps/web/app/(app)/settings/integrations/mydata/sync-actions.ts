"use server";

// Sync controls for the myDATA settings page. Every export is a public
// endpoint: each checks the session, the owner or admin role and the
// organisation. None of them submits, cancels or issues an invoice.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { enabledIntegrations } from "@/lib/country";
import {
  authorize,
  authorizeSession,
  DEMO_LIMIT,
  isRefusedInDemo,
} from "@/lib/permissions";
import type { SessionContext } from "@/lib/session";
import { enqueueIntegrationSync, QueueUnavailableError } from "@/lib/jobs";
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
        | "unavailable"
        | typeof DEMO_LIMIT;
    };

const startDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The session org when the user may manage the sync and credentials exist. */
async function managerOrg(): Promise<
  | {
      orgId: string;
      session: SessionContext;
    }
  | { error: "forbidden" | "noCredentials" }
> {
  const session = await authorizeSession("settings.manage");
  if (!session) return { error: "forbidden" };
  const enabled = await enabledIntegrations(db, session.org);
  return enabled.some((i) => i.kind === "mydata")
    ? { orgId: session.org.id, session }
    : { error: "noCredentials" };
}

/** Queues a run for the org; false when the queue (Redis) is unreachable. */
async function queueManualSync(orgId: string): Promise<boolean> {
  try {
    await enqueueIntegrationSync("mydata", orgId, "manual");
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
  if (isRefusedInDemo({ demo: who.session.user.isDemo }, "sync_mydata_now")) {
    return { ok: false, error: DEMO_LIMIT };
  }
  if (!(await queueManualSync(who.orgId))) {
    return { ok: false, error: "unavailable" };
  }
  log.info("sync requested", { orgId: who.orgId });
  revalidatePath(MYDATA_SETTINGS_PATH);
  return { ok: true };
}

/**
 * Re-reads history from the start date and queues a run. Refused while a run is
 * going: the queue would drop the new run and the reset would stop the old one.
 */
export async function rescan(): Promise<SyncActionResult> {
  const who = await managerOrg();
  if ("error" in who) return { ok: false, error: who.error };
  if (isRefusedInDemo({ demo: who.session.user.isDemo }, "rescan_mydata")) {
    return { ok: false, error: DEMO_LIMIT };
  }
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

type MarkPaidError =
  | "forbidden"
  | "noCredentials"
  | "invalidDate"
  | "invalidInput"
  | "nothing"
  | "periodClosed";

export type MarkPaidPreviewResult =
  { ok: true; preview: MarkPaidPreview } | { ok: false; error: MarkPaidError };

export type MarkPaidConfirmResult =
  | { ok: true; count: number }
  | { ok: false; error: MarkPaidError }
  | { ok: false; error: "changed"; preview: MarkPaidPreview };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const confirmSchema = z.object({
  date: isoDate,
  count: z.number().int().positive(),
  total: z.string().regex(/^\d{1,12}\.\d{2}$/),
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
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
  const ctx = await contextForWeb();
  return {
    orgId: who.orgId,
    userId: who.session.user.id,
    today: todayFor(ctx),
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
  const { date, count, total, fingerprint } = parsed.data;
  if (!validCutoff(date, who.today)) return { ok: false, error: "invalidDate" };

  const result = await confirmMarkPaid(
    who.orgId,
    who.userId,
    date,
    { count, total, fingerprint },
    { today: who.today },
  );
  if (result.status === "done") {
    revalidatePath("/invoices");
    revalidatePath("/dashboard");
    revalidatePath(MYDATA_SETTINGS_PATH);
    return { ok: true, count: result.count };
  }
  if (result.status === "period_closed") {
    return { ok: false, error: "periodClosed" };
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
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, error: "forbidden" };
  const parsed = batchPageSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalidInput" };
  const { batchId, page } = parsed.data;
  return {
    ok: true,
    ...(await listBatchInvoices(principal.orgId, batchId, page)),
  };
}

/** The latest bulk changes of the organisation. Owner and admin only. */
export async function getRecentBulkBatches() {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false as const, error: "forbidden" as const };
  const batches = await listBulkBatches(principal.orgId);
  return {
    ok: true as const,
    batches: batches.map((b) => ({
      ...b,
      createdAt: b.createdAt.toISOString(),
    })),
  };
}
