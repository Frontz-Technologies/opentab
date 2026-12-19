import { getSession } from "@/lib/session";
import { can, type Permission } from "./permissions";
import type { Principal } from "./principal";

/**
 * Checks the signed-in user's role against the permission map. Throws
 * `Unauthorized` with no session; returns null when the role lacks the
 * permission. Call it first in an action, before parsing input.
 */
export async function authorize(
  permission: Permission,
): Promise<Principal | null> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (!can(session.role, permission)) return null;
  return {
    orgId: session.org.id,
    userId: session.user.id,
    role: session.role,
  };
}
