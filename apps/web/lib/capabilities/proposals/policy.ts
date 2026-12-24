import type { ExecutionContext } from "../core/context";
import type { Risk } from "../core/define";

/** What happens to a write: it runs, it waits for the user, or it never runs. */
export type Decision = "run" | "ask" | "refuse";

/**
 * The one table that decides whether an agent or MCP write runs alone.
 * R0 reads run. R3 never runs here. In Manual every write asks; Auto runs R1
 * and still asks for R2. An MCP client has no thread, so no mark of outside
 * text exists for it: its writes always ask, whatever the mode.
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
