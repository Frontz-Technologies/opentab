/**
 * Role permissions. `PERMISSIONS` is the single map; `authorize` guards an
 * action and returns the `Principal`; `can` answers for a screen.
 *
 * @example
 *   const principal = await authorize("books.write");
 *   if (!principal) return { success: false, error: FORBIDDEN };
 */
export { PERMISSIONS, can } from "./permissions";
export type { Permission, Role } from "./permissions";
export { FORBIDDEN } from "./errors";
export type { Principal } from "./principal";
export {
  DEMO_LIMIT,
  DEMO_LIMITS,
  DEMO_REASON,
  demoRefusal,
  isDemoRefusedAuthPath,
  isRefusedInDemo,
} from "./demo-limits";
export type { DemoRefusal } from "./demo-limits";
export {
  authorize,
  authorizeSession,
  getPrincipal,
  getPrincipalContext,
} from "./authorize";
