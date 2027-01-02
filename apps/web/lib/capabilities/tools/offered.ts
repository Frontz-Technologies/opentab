import { can } from "@/lib/permissions";
import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";

/**
 * The one check of what the assistant may see and call. An MCP write is never
 * offered as a tool, only as a proposal (`proposal: true`).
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
