import "server-only";
import type { SessionContext } from "@/lib/session";
import { createLogger } from "@/lib/logging";
import {
  execute,
  type CapabilityName,
  type ExecutionContext,
} from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { getVatPositionOnce } from "./vat-position";
import {
  buildRevenueWidget,
  buildTaxWidget,
  buildUnpaidWidget,
  buildVatWidget,
  type PinnedWidget,
} from "./build";

const log = createLogger("dashboard-widgets");

/**
 * Runs the registry queries the chat uses so widget and chat agree. A failing
 * tool yields an error card; never rejects.
 */
export async function loadPinnedWidgets(
  session: SessionContext,
): Promise<PinnedWidget[]> {
  const specs: {
    id: PinnedWidget["id"];
    tool: CapabilityName;
    input: unknown;
    build: (output: unknown) => PinnedWidget;
    /** Replaces the plain tool call, to share its answer with other callers. */
    run?: (ctx: ExecutionContext) => Promise<unknown>;
  }[] = [
    {
      id: "revenue",
      tool: "get_revenue_summary",
      input: { period: "ytd" },
      build: buildRevenueWidget,
    },
    {
      id: "unpaid",
      tool: "list_unpaid_invoices",
      input: { limit: 1 },
      build: buildUnpaidWidget,
    },
    {
      id: "tax",
      tool: "get_tax_set_aside",
      input: {},
      build: buildTaxWidget,
    },
    {
      id: "vat",
      tool: "get_vat_position",
      input: { which: "current" },
      run: (ctx: ExecutionContext) => getVatPositionOnce(ctx, "current"),
      build: buildVatWidget,
    },
  ];
  let ctx;
  try {
    ctx = await contextForWeb();
  } catch (e) {
    log.error("widget context failed", {
      orgId: session.org.id,
      error: e instanceof Error ? e.message : String(e),
    });
    return specs.map((s) => ({ id: s.id, state: "error" as const }));
  }
  const results = await Promise.allSettled(
    specs.map(async (s) => {
      if (s.run) return s.run(ctx);
      const result = await execute(s.tool, s.input, ctx);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    }),
  );
  return results.map((r, i) => {
    let widget: PinnedWidget =
      r.status === "fulfilled"
        ? specs[i].build(r.value)
        : { id: specs[i].id, state: "error" as const };
    if (r.status === "fulfilled" && widget.state === "error") {
      log.error("widget output did not match its shape", {
        orgId: session.org.id,
        widget: specs[i].id,
      });
    }
    return widget;
  });
}
