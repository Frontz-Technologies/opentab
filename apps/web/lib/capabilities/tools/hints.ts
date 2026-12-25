import type { Capability } from "../core/define";
import type { ToolName } from "./catalogue";

const IDEMPOTENT: readonly ToolName[] = [
  "describe",
  "search",
  "get",
  "report",
  "update",
  "delete",
];

/**
 * The MCP annotations of a tool, from the capabilities behind it. All four are
 * always sent: the specification's defaults are destructive and open-world.
 * They only help the client's own prompts; no rule of ours depends on them.
 */
export function hintsOf(tool: ToolName, caps: readonly Capability[]) {
  return {
    readOnlyHint: caps.every((c) => c.risk === "R0"),
    destructiveHint:
      tool === "update" ||
      tool === "delete" ||
      caps.some((c) => c.risk === "R2"),
    idempotentHint: IDEMPOTENT.includes(tool),
    openWorldHint: false,
  };
}
