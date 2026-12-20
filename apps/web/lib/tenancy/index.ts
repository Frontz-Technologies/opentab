/**
 * Tenant transactions: `inOrg` opens one transaction with the organisation
 * (and user) set for row-level security. Rules: AGENTS.md.
 */
export { inOrg, NestedTenantScopeError } from "./scope";
export type { InOrgOptions, TenantIdentity } from "./scope";
export { currentTenant } from "./store";
export type { ActiveTenant } from "./store";
export { appDb } from "./pool";
export { commandScope, guardSharedDb } from "./db-guard";
