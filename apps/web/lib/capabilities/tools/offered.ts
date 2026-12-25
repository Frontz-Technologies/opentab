import { can } from "@/lib/permissions";
import type { Capability } from "../core/define";
import type { ExecutionContext } from "../core/context";

/** `writes: false` leaves every write out, for a caller that cannot run one yet. */
export type ToolOptions = { writes?: boolean };

/**
 * Whether the assistant may see and call a capability for this user: it is on
 * the channel, not R3, allowed for the role, and no write for a role that cannot write books
 * (or none at all with `writes: false`). The catalogue and every tool ask this one function.
 */
export function offered(
  ctx: ExecutionContext,
  cap: Capability,
  opts: ToolOptions = {},
): boolean {
  if (!cap.surfaces.includes(ctx.channel)) return false;
  if (cap.risk === "R3") return false;
  if (!can(ctx.principal.role, cap.permission)) return false;
  if (cap.effect === "read") return true;
  if (opts.writes === false) return false;
  // A write that cannot show its diff cannot be proposed, so it is not listed.
  return !!cap.facts && can(ctx.principal.role, "books.write");
}
