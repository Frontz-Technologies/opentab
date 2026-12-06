import { createLogger } from "@/lib/logging";
import { getCatalogueTool } from "./registry";
import { ToolError, type CatalogueTool, type ToolContext } from "./types";

const log = createLogger("tool-catalogue");

/** Largest serialized output a tool may return. */
const MAX_OUTPUT_BYTES = 32 * 1024;

/**
 * The one way to run a tool: parse the input, run the handler, check the
 * output against the tool's schema and size cap. Chat, MCP and server
 * components all call this, so they get identical results. Logs the tool
 * name, org, duration and size, never arguments or output.
 */
export async function executeTool(
  tool: CatalogueTool,
  ctx: ToolContext,
  rawInput: unknown,
): Promise<unknown> {
  const started = Date.now();
  const parsed = tool.inputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new ToolError(
      "invalid_input",
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; "),
    );
  }
  let raw: unknown;
  try {
    raw = await tool.handler(ctx, parsed.data);
  } catch (e) {
    if (e instanceof ToolError) throw e;
    // A database or library error can carry SQL and parameters (the org
    // id); the AI SDK hands tool error text to the model, so keep it out.
    log.error("tool handler failed", {
      tool: tool.name,
      orgId: ctx.orgId,
      error: e instanceof Error ? e.message : String(e),
    });
    throw new ToolError("failed", `${tool.name} could not be completed`);
  }
  const checked = tool.outputSchema.safeParse(raw);
  if (!checked.success) {
    log.error("tool output failed its schema", {
      tool: tool.name,
      orgId: ctx.orgId,
    });
    throw new ToolError("invalid_output", `${tool.name} produced bad output`);
  }
  const bytes = Buffer.byteLength(JSON.stringify(checked.data));
  if (bytes > MAX_OUTPUT_BYTES) {
    throw new ToolError(
      "output_too_large",
      `${tool.name} output is ${bytes} bytes, the limit is ${MAX_OUTPUT_BYTES}`,
    );
  }
  log.info("tool executed", {
    tool: tool.name,
    orgId: ctx.orgId,
    durationMs: Date.now() - started,
    bytes,
  });
  return checked.data;
}

/** Runs a registered tool by name, for callers that hold no definition. */
export async function runCatalogueTool(
  name: string,
  ctx: ToolContext,
  rawInput: unknown,
): Promise<unknown> {
  const tool = getCatalogueTool(name);
  if (!tool) throw new ToolError("invalid_input", `unknown tool ${name}`);
  return executeTool(tool, ctx, rawInput);
}
