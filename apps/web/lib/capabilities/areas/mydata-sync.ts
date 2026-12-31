import { z } from "zod";
import {
  confirmMarkPaid,
  enabledIntegrations,
  isSyncRunning,
  listBatchInvoices,
  listBulkBatches,
  previewMarkPaid,
  rescanHistory,
  setStartDate,
} from "@/lib/country";
import { enqueueIntegrationSync, QueueUnavailableError } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { todayFor, type HandlerContext } from "../core/context";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { reasonError } from "../core/errors";

// The controls of the inbound myDATA sync. None of them submits, cancels or
// issues an invoice.

const log = createLogger("mydata-sync-controls");

const entity = defineEntity({
  name: "mydata_sync",
  title: "myDATA sync",
  description: "The import of the organisation's documents from myDATA.",
  singleton: true,
});

const base = {
  entity: entity.name,
  operation: "act",
  target: "entity",
  permission: "settings.manage",
  surfaces: ["web"],
} as const;
const write = { ...base, effect: "write", risk: "R1" } as const;
const read = { ...base, effect: "read", risk: "R0" } as const;

const SETTINGS_PAGE = "/settings/integrations/mydata";
const settingsPage = () => [SETTINGS_PAGE];
const OK = z.object({ ok: z.literal(true) });

const preview = z.object({
  count: z.number(),
  total: z.string(),
  oldest: z.string().nullable(),
  newest: z.string().nullable(),
  fingerprint: z.string().optional(),
});

async function requireConnected(ctx: HandlerContext) {
  const enabled = await enabledIntegrations(ctx.db, {
    id: ctx.principal.orgId,
    countryCode: ctx.org.countryCode,
  });
  if (!enabled.some((i) => i.kind === "mydata")) {
    throw reasonError(
      "invalid_state",
      "myDATA is not connected.",
      "no_credentials",
    );
  }
}

const invalidDate = () =>
  reasonError("invalid_input", "The date is not valid.", "invalid_date");

const busy = () =>
  reasonError("conflict", "Another change was in progress.", "busy");

/** A real calendar date that is not after today in the user's time zone. */
function requireCutoff(ctx: HandlerContext, date: string) {
  const parsed = z.iso.date().safeParse(date);
  if (!parsed.success || date > todayFor(ctx)) throw invalidDate();
}

/** Queues a run after the commit. A second one while one waits or runs is dropped. */
function queueSync(ctx: HandlerContext) {
  const { orgId } = ctx.principal;
  ctx.afterCommit(async () => {
    try {
      await enqueueIntegrationSync("mydata", orgId, "manual");
    } catch (err) {
      if (!(err instanceof QueueUnavailableError)) throw err;
      log.warn("sync not queued: job queue unavailable", { orgId });
      throw reasonError(
        "unavailable",
        "The job queue is not reachable.",
        "unavailable",
      );
    }
  });
}

const syncNow = defineCapability({
  ...write,
  name: "sync_mydata_now",
  action: "sync_now",
  title: "Sync myDATA now",
  description: "Queues one run of the import from myDATA.",
  input: z.object({}).strict(),
  output: OK,
  revalidate: settingsPage,
  handler: async (ctx) => {
    await requireConnected(ctx);
    queueSync(ctx);
    return { ok: true as const };
  },
});

const rescan = defineCapability({
  ...write,
  name: "rescan_mydata",
  action: "rescan",
  title: "Read the myDATA history again",
  description:
    "Reads the whole history again from the saved start date and queues a run.",
  input: z.object({}).strict(),
  output: OK,
  revalidate: settingsPage,
  handler: async (ctx) => {
    await requireConnected(ctx);
    const { orgId } = ctx.principal;
    // The queue would drop the new run, and the reset would stop the old one.
    if (await isSyncRunning(ctx.db, orgId)) {
      throw reasonError("invalid_state", "A sync is running.", "running");
    }
    if (!(await rescanHistory(ctx.db, orgId)).ok) throw busy();
    queueSync(ctx);
    return { ok: true as const };
  },
});

const saveStartDate = defineCapability({
  ...write,
  name: "set_mydata_start_date",
  action: "set_start_date",
  title: "Set the myDATA start date",
  description:
    "Sets the earliest issue date the import keeps. It takes effect at the next run.",
  input: z.object({ date: z.string() }),
  output: OK,
  revalidate: settingsPage,
  handler: async (ctx, { date }) => {
    await requireConnected(ctx);
    const result = await setStartDate(ctx.db, ctx.principal.orgId, date);
    if (!result.ok) throw result.reason === "busy" ? busy() : invalidDate();
    return { ok: true as const };
  },
});

const previewPaid = defineCapability({
  ...read,
  name: "preview_mydata_mark_paid",
  action: "preview_mark_paid",
  title: "Preview marking imported invoices as paid",
  description:
    "Count and open total of the imported sales invoices issued before a date.",
  input: z.object({ date: z.string() }),
  output: preview,
  handler: async (ctx, { date }) => {
    await requireConnected(ctx);
    requireCutoff(ctx, date);
    return previewMarkPaid(ctx.db, ctx.principal.orgId, date);
  },
});

const markPaid = defineCapability({
  ...write,
  risk: "R2",
  name: "mark_mydata_imported_paid",
  action: "mark_paid",
  title: "Mark imported invoices as paid",
  description:
    "Pays the previewed imported sales invoices. Writes nothing if the set changed.",
  input: z.object({
    date: z.string(),
    count: z.number().int().positive(),
    total: z.string().regex(/^\d{1,12}\.\d{2}$/),
    fingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("done"),
      batchId: z.uuid(),
      count: z.number(),
    }),
    z.object({ kind: z.literal("changed"), preview }),
    z.object({ kind: z.literal("nothing") }),
    z.object({ kind: z.literal("period_closed") }),
  ]),
  auditId: (_input, output) => {
    const result = output as { kind: string; batchId?: string } | undefined;
    return result?.batchId ?? null;
  },
  revalidate: (_input, output) =>
    output.kind === "done" ? ["/invoices", "/dashboard", SETTINGS_PAGE] : [],
  handler: async (ctx, { date, ...expected }) => {
    await requireConnected(ctx);
    requireCutoff(ctx, date);
    const { orgId, userId } = ctx.principal;
    const result = await confirmMarkPaid(
      ctx.db,
      orgId,
      userId,
      date,
      expected,
      { today: todayFor(ctx) },
    );
    switch (result.status) {
      case "done":
        return {
          kind: "done" as const,
          batchId: result.batchId,
          count: result.count,
        };
      case "changed":
        return { kind: "changed" as const, preview: result.preview };
      default:
        return { kind: result.status };
    }
  },
});

const batchInvoices = defineCapability({
  ...read,
  name: "get_mydata_batch_invoices",
  action: "batch_invoices",
  title: "Invoices of a bulk payment",
  description: "One page of the invoices a batch marked as paid.",
  input: z.object({
    batchId: z.uuid(),
    page: z.number().int().min(1).max(10_000),
  }),
  output: z.object({
    invoices: z.array(
      z.object({
        id: z.uuid(),
        number: z.string().nullable(),
        client: z.string(),
        total: z.string(),
        currency: z.string(),
      }),
    ),
    total: z.number(),
  }),
  handler: async (ctx, { batchId, page }) => {
    await requireConnected(ctx);
    return listBatchInvoices(ctx.db, ctx.principal.orgId, batchId, page);
  },
});

const bulkBatches = defineCapability({
  entity: entity.name,
  operation: "search",
  effect: "read",
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  name: "search_mydata_bulk_batches",
  title: "Latest bulk payments",
  description: "The latest batches of imported invoices marked as paid.",
  input: z.object({}).strict(),
  output: z.object({
    batches: z.array(
      z.object({
        batchId: z.uuid(),
        createdAt: z.string(),
        by: z.string().nullable(),
        cutoff: z.string(),
        count: z.number(),
        total: z.string(),
        currency: z.string().nullable(),
      }),
    ),
  }),
  handler: async (ctx) => {
    await requireConnected(ctx);
    const batches = await listBulkBatches(ctx.db, ctx.principal.orgId);
    return {
      batches: batches.map((b) => ({
        ...b,
        createdAt: b.createdAt.toISOString(),
      })),
    };
  },
});

export const mydataSyncArea = {
  entities: [entity],
  capabilities: [
    syncNow,
    rescan,
    saveStartDate,
    previewPaid,
    markPaid,
    batchInvoices,
    bulkBatches,
  ],
};
