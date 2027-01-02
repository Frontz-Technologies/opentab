import type { ExecutionContext } from "../core/context";
import type { Risk } from "../core/define";

/** What happens to a write: it runs, it waits for the user, or it never runs. */
export type Decision = "run" | "ask" | "refuse";

/**
 * Whether an agent or MCP write runs alone: R0 runs, R3 never, Manual asks,
 * Auto asks for R2. An MCP write always asks.
 */
export function policy(input: {
  risk: Risk;
  mode: ExecutionContext["approvalMode"];
  channel: ExecutionContext["channel"];
}): Decision {
  if (input.risk === "R0") return "run";
  if (input.risk === "R3") return "refuse";
  if (input.channel === "mcp") return "ask";
  return input.mode === "auto" && input.risk === "R1" ? "run" : "ask";
}
