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
  // Loaded here, not at the top: the session module pulls in auth, which
  // imports modules that use `can`, and a static import would be a cycle.
  const { getSession } = await import("@/lib/session");
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (!can(session.role, permission)) return null;
  return {
    orgId: session.org.id,
    userId: session.user.id,
    role: session.role,
  };
}
