/**
 * Role permissions. `PERMISSIONS` is the single map; `can` answers for a
 * screen. An action is guarded by `authorize` of `@/lib/authorize`.
 *
 * @example
 *   if (!can(role, "books.write")) return { success: false, error: FORBIDDEN };
 */
export { PERMISSIONS, can } from "./permissions";
export type { Permission, Role } from "./permissions";
export { FORBIDDEN } from "./errors";
export type { Principal } from "./principal";
export {
  DEMO_LIMITS,
  DEMO_REASON,
  demoRefusal,
  isDemoRefusedAuthPath,
} from "./demo-limits";
export type { DemoRefusal } from "./demo-limits";
