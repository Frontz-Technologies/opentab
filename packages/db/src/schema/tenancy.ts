import { sql, type SQL } from "drizzle-orm";
import { pgPolicy, type AnyPgColumn } from "drizzle-orm/pg-core";

// The only home of the row-level security expressions. The app sets the org and
// user per transaction (`set_config(..., true)`); outside a scope the setting is
// unset or '', and nullif turns both into NULL, so no row matches.
const currentOrg = sql`nullif(current_setting('app.org_id', true), '')::uuid`;
const currentUser = sql`nullif(current_setting('app.user_id', true), '')`;

/** Policy for a table with an `org_id` column: rows of the current org only. */
export const orgIsolation = (orgId: AnyPgColumn) =>
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${orgId} = ${currentOrg}`,
    withCheck: sql`${orgId} = ${currentOrg}`,
  });

const rowOfOrg = (id: AnyPgColumn): SQL => sql`${id} = ${currentOrg}`;

/**
 * An organisation is visible to a transaction that names it, and to a user
 * context for the organisation the user belongs to (session and role lookups
 * run before the org is known). Writes need the org context.
 */
export const organisationPolicies = (
  id: AnyPgColumn,
  membershipOrgId: AnyPgColumn,
  membershipUserId: AnyPgColumn,
) =>
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${rowOfOrg(id)} or ${id} in (select ${membershipOrgId} from "org_membership" where ${membershipUserId} = ${currentUser})`,
    withCheck: rowOfOrg(id),
  });

/**
 * A membership is visible for the current org and for the current user, so a
 * user can find their own org. Writes need the org context: a user context
 * alone cannot add a membership.
 */
export const membershipPolicies = (orgId: AnyPgColumn, userId: AnyPgColumn) =>
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${orgId} = ${currentOrg} or ${userId} = ${currentUser}`,
    withCheck: sql`${orgId} = ${currentOrg}`,
  });
