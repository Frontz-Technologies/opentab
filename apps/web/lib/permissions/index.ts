/**
 * `can` answers for a screen only; an action is guarded by `authorize` of
 * `@/lib/authorize`.
 *
 * @example
 *   if (!can(role, "books.write")) return { success: false, error: FORBIDDEN };
 */
export { PERMISSIONS, can } from "./permissions";
export type { MemberRole, Permission, Role } from "./permissions";
export { FORBIDDEN } from "./errors";
export type { Principal } from "./principal";
export {
  DEMO_LIMITS,
  DEMO_REASON,
  demoRefusal,
  isDemoRefusedAuthPath,
} from "./demo-limits";
