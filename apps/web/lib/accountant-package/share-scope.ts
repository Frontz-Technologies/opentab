import type { Db } from "@opentab/db";
import { inOrg, resolveSharePackage } from "@/lib/tenancy";

/**
 * Runs `fn` in a tenant scope for the organisation that owns the link, with
 * the id of its package. Null when the token matches no package. The visitor
 * has no account: the token hash is the only key, and it only leads to the
 * organisation whose package it opens.
 */
export async function inShare<T>(
  tokenHash: string,
  fn: (db: Db, packageId: string) => Promise<T | null>,
  options: { readOnly?: boolean } = {},
): Promise<T | null> {
  const found = await resolveSharePackage(tokenHash);
  if (!found) return null;
  return inOrg(
    { orgId: found.orgId },
    (db) => fn(db, found.packageId),
    options,
  );
}
