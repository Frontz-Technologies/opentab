import { can } from "@/lib/permissions";
import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";

/**
 * Whether the assistant may see and call a capability for this user: it is on
 * the channel, not R3, allowed for the role, and no write for a role that cannot write books.
 * A write is never offered as an MCP tool until proposals are wired to it;
 * a proposal itself may exist on MCP (`proposal: true`: the row's own check).
 * The catalogue and every tool ask this one function.
 */
export function offered(
  ctx: ExecutionContext,
  cap: Capability,
  opts: { proposal?: boolean } = {},
): boolean {
  if (!cap.surfaces.includes(ctx.channel)) return false;
  if (ctx.channel === "mcp" && cap.effect === "write" && !opts.proposal)
    return false;
  if (cap.risk === "R3") return false;
  if (!can(ctx.principal.role, cap.permission)) return false;
  if (cap.effect === "read") return true;
  // A write that cannot show its diff cannot be proposed, so it is not listed.
  return !!cap.facts && can(ctx.principal.role, "books.write");
}
