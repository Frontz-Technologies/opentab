import "server-only";
import type { SessionContext } from "@/lib/session";
import { createLogger } from "@/lib/logging";
import {
  executeTool,
  getCatalogueTool,
  getToolContext,
} from "@/lib/tool-catalogue";
import {
  buildRevenueWidget,
  buildTaxWidget,
  buildUnpaidWidget,
  buildVatWidget,
  type PinnedWidget,
} from "./build";

const log = createLogger("dashboard-widgets");

/**
 * Runs the catalogue tools the chat uses, so a widget and the chat answer
 * with the same numbers. One failing tool gives an error card; the others
 * and the page stay. Never rejects.
 */
export async function loadPinnedWidgets(
  session: SessionContext,
): Promise<PinnedWidget[]> {
  const specs = [
    {
      id: "revenue" as const,
      tool: "get_revenue_summary",
      input: { period: "ytd" },
      build: buildRevenueWidget,
    },
    {
      id: "unpaid" as const,
      tool: "list_unpaid_invoices",
      input: { limit: 1 },
      build: buildUnpaidWidget,
    },
    {
      id: "tax" as const,
      tool: "get_tax_set_aside",
      input: {},
      build: buildTaxWidget,
    },
    {
      id: "vat" as const,
      tool: "get_vat_position",
      input: { which: "current" },
      build: buildVatWidget,
    },
  ];
  let ctx;
  try {
    ctx = await getToolContext(session);
  } catch (e) {
    log.error("widget context failed", {
      orgId: session.org.id,
      error: e instanceof Error ? e.message : String(e),
    });
    return specs.map((s) => ({ id: s.id, state: "error" as const }));
  }
  const results = await Promise.allSettled(
    specs.map(async (s) => {
      const tool = getCatalogueTool(s.tool);
      if (!tool) throw new Error(`unknown tool ${s.tool}`);
      return executeTool(tool, ctx, s.input);
    }),
  );
  return results.map((r, i) => {
    const widget =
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
