import { can, type Permission, type Principal } from "@/lib/permissions";
import { getSession, type SessionContext } from "@/lib/session";

async function currentSession(): Promise<SessionContext> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  return session;
}

function principalOf(session: SessionContext): Principal & { userId: string } {
  return {
    orgId: session.org.id,
    userId: session.user.id,
    role: session.role,
    demo: session.user.isDemo === true,
  };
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
    timeZone: session.user.timeZone,
  };
}

/**
 * Checks the signed-in user's role; call it first in an action. Throws
 * `Unauthorized` with no session, returns null when the role lacks the permission.
 */
export async function authorize(
  permission: Permission,
): Promise<(Principal & { userId: string }) | null> {
  const principal = principalOf(await currentSession());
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
