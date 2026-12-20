/**
 * Tenant transactions: `inOrg` opens one transaction with the organisation
 * (and user) set for row-level security. Rules: AGENTS.md.
 */
export { currentTenant, inOrg, NestedTenantScopeError } from "./scope";
export type { ActiveTenant, InOrgOptions, TenantIdentity } from "./scope";
