/**
 * Tenant transactions: `inOrg` opens one transaction with the organisation
 * (and user) set for row-level security. Rules: AGENTS.md.
 */
export {
  inOrg,
  NestedTenantScopeError,
  TenantScopeAbortedError,
} from "./scope";
export type { InOrgOptions, TenantIdentity } from "./scope";
export { currentTenant, markNestedFailure, runInTenant } from "./store";
export type { ActiveTenant } from "./store";
export { commandScope, guardSharedDb } from "./db-guard";
export { system } from "./system";
export type { SystemLookups, ClaimedOutboxRow } from "./system";
