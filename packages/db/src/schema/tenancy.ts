import { sql, type SQL } from "drizzle-orm";
import { pgPolicy, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";

// The only home of the row-level security expressions. The app sets the org and
// user per transaction (`set_config(..., true)`). Outside a scope the setting is
// unset or '': a table with an `org_id` column then raises an error (42704 or
// 22P02) instead of answering with no rows. `organisation` and `org_membership`
// also serve `inUser`, where only the user is set, so they raise only when
// neither is set.
const strictOrg = sql`current_setting('app.org_id')::uuid`;
const currentOrg = sql`coalesce(nullif(current_setting('app.org_id', true), ''), case when coalesce(current_setting('app.user_id', true), '') = '' then 'no tenant scope' end)::uuid`;
const currentUser = sql`nullif(current_setting('app.user_id', true), '')`;

/** Policy for a table with an `org_id` column: rows of the current org only. */
export const orgIsolation = (orgId: AnyPgColumn) =>
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${orgId} = ${strictOrg}`,
    withCheck: sql`${orgId} = ${strictOrg}`,
  });

/**
 * Policy for a line or attachment: a row is read, added, changed and removed only while its
 * parent document is visible in the scope. The parent has its own policy, so this one raises
 * outside a scope like the others; the same check on `WITH CHECK` keeps a row from moving to
 * a parent of another organisation (inside one organisation it can move).
 */
export const parentIsolation = (
  parent: PgTable,
  parentId: AnyPgColumn,
  parentRef: AnyPgColumn,
) => {
  const visible = sql`exists (select 1 from ${parent} where ${parentId} = ${parentRef})`;
  return pgPolicy("parent_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: visible,
    withCheck: visible,
  });
};

const rowOfOrg = (id: AnyPgColumn): SQL => sql`${id} = ${currentOrg}`;

/**
 * An organisation is read, written and deleted only in a transaction that names it.
 * A second, read-only policy lets a user context find the organisation it belongs to
 * (session and role lookups run before the org is known).
 */
export const organisationPolicies = (id: AnyPgColumn) => [
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: rowOfOrg(id),
    withCheck: rowOfOrg(id),
  }),
  pgPolicy("user_lookup", {
    as: "permissive",
    for: "select",
    to: "public",
    using: sql`${id} in (select "org_id" from "org_membership" where "user_id" = ${currentUser})`,
  }),
];

/**
 * A membership is read, written and deleted only for the current org. A second,
 * read-only policy lets a user context see its own memberships, so it can find its org.
 */
export const membershipPolicies = (orgId: AnyPgColumn, userId: AnyPgColumn) => [
  pgPolicy("org_isolation", {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${orgId} = ${currentOrg}`,
    withCheck: sql`${orgId} = ${currentOrg}`,
  }),
  pgPolicy("user_lookup", {
    as: "permissive",
    for: "select",
    to: "public",
    using: sql`${userId} = ${currentUser}`,
  }),
];
