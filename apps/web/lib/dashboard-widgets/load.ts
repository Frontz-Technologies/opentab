import "server-only";
import type { SessionContext } from "@/lib/session";
import { createLogger } from "@/lib/logging";
import {
  executeTool,
  getCatalogueTool,
  getToolContext,
  type ToolContext,
} from "@/lib/tool-catalogue";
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
 * Runs the catalogue tools the chat uses, so a widget and the chat answer
 * with the same numbers. One failing tool gives an error card; the others
 * and the page stay. Never rejects.
 */
export async function loadPinnedWidgets(
  session: SessionContext,
): Promise<PinnedWidget[]> {
  const specs: {
    id: PinnedWidget["id"];
    tool: string;
    input: unknown;
    build: (output: unknown) => PinnedWidget;
    /** Replaces the plain tool call, to share its answer with other callers. */
    run?: (ctx: ToolContext) => Promise<unknown>;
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
      run: (ctx: ToolContext) => getVatPositionOnce(ctx, "current"),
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
      return s.run ? s.run(ctx) : executeTool(tool, ctx, s.input);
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
