import { can, type Permission } from "./permissions";
import type { Principal } from "./principal";
import type { SessionContext } from "@/lib/session";

// The session module is loaded inside the function, not at the top: it pulls in
// auth, which imports modules that use `can`, and a static import is a cycle.
async function currentSession(): Promise<SessionContext> {
  const { getSession } = await import("@/lib/session");
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  return session;
}

function principalOf(session: SessionContext): Principal {
  return {
    orgId: session.org.id,
    userId: session.user.id,
    role: session.role,
    demo: session.user.isDemo === true,
  };
}

/** The signed-in user as a `Principal`. Throws `Unauthorized` with no session. */
export async function getPrincipal(): Promise<Principal> {
  return principalOf(await currentSession());
}

/**
 * The principal plus the organisation and locale facts the session already
 * holds, for building an execution context without another query.
 */
export async function getPrincipalContext() {
  const session = await currentSession();
  return {
    principal: principalOf(session),
    countryCode: session.org.countryCode,
    baseCurrency: session.org.defaultCurrency,
    locale: session.user.locale,
  };
}

/**
 * Checks the signed-in user's role against the permission map. Throws
 * `Unauthorized` with no session; returns null when the role lacks the
 * permission. Call it first in an action, before parsing input.
 */
export async function authorize(
  permission: Permission,
): Promise<Principal | null> {
  const principal = await getPrincipal();
  return can(principal.role, permission) ? principal : null;
}

/**
 * Same check for an action that also reads the organisation or the user's
 * locale from the session. Prefer `authorize` when the `Principal` is enough.
 */
export async function authorizeSession(
  permission: Permission,
): Promise<SessionContext | null> {
  const session = await currentSession();
  return can(session.role, permission) ? session : null;
}
