import { z } from "zod";
import {
  PeriodOverlapError,
  closePeriod,
  listPeriods,
  reopenPeriod,
} from "@/lib/books";
import { createFiscalPeriodSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";

const fiscalPeriodEntity = defineEntity({
  name: "fiscal_period",
  title: "Accounting period",
  description: "A date range that can be closed to further changes.",
  singleton: false,
});

const periodOutput = z.object({
  id: z.uuid(),
  startsOn: z.string(),
  endsOn: z.string(),
  closed: z.boolean(),
});

const SETTINGS_PAGE = "/settings/periods";

function refusal(
  code: "conflict" | "invalid_state" | "not_found",
  message: string,
  reason: string,
) {
  return new CapabilityError(code, message, {
    issues: [{ path: "reason", message: reason }],
  });
}

const searchFiscalPeriods = defineCapability({
  name: "search_fiscal_periods",
  entity: "fiscal_period",
  operation: "search",
  effect: "read",
  title: "List accounting periods",
  description: "Lists the closed and reopened accounting periods.",
  input: z.object({}),
  output: z.object({ items: z.array(periodOutput) }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  handler: async (ctx) => ({
    items: await listPeriods(ctx.db, ctx.principal.orgId),
  }),
});

const closeFiscalPeriod = defineCapability({
  name: "close_fiscal_period",
  entity: "fiscal_period",
  operation: "create",
  effect: "write",
  title: "Close an accounting period",
  description: "Stops changes to records dated inside the period.",
  input: createFiscalPeriodSchema,
  output: periodOutput,
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => [SETTINGS_PAGE],
  handler: async (ctx, input) => {
    try {
      return await closePeriod(ctx.db, {
        orgId: ctx.principal.orgId,
        userId: ctx.principal.userId ?? null,
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        now: ctx.now(),
      });
    } catch (e) {
      if (!(e instanceof PeriodOverlapError)) throw e;
      throw refusal("conflict", e.message, "period_overlap");
    }
  },
});

const reopenFiscalPeriod = defineCapability({
  name: "reopen_fiscal_period",
  entity: "fiscal_period",
  operation: "act",
  action: "reopen",
  target: "record",
  effect: "write",
  title: "Reopen an accounting period",
  description: "Allows changes to records dated inside the period again.",
  input: z.object({ id: z.uuid() }),
  output: periodOutput,
  risk: "R3",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => [SETTINGS_PAGE],
  handler: async (ctx, input) => {
    const period = await reopenPeriod(ctx.db, {
      orgId: ctx.principal.orgId,
      id: input.id,
    });
    if (period === "not_found") {
      throw refusal("not_found", "Period not found", "period_not_found");
    }
    if (period === "not_closed") {
      throw refusal(
        "invalid_state",
        "The period is already open",
        "period_open",
      );
    }
    return period;
  },
});

export const fiscalPeriodArea = {
  entities: [fiscalPeriodEntity],
  capabilities: [searchFiscalPeriods, closeFiscalPeriod, reopenFiscalPeriod],
};
