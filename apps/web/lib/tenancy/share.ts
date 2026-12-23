import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { appDb } from "./pool";

/** The package behind a share link, as the routing keys of its organisation. */
export type SharedPackage = { packageId: string; orgId: string };

/**
 * Finds the package behind a share link's token hash. A visitor has no
 * organisation yet, so this is the one lookup that runs without a scope: the
 * database function `resolve_share_package` returns the two ids and nothing
 * else. Read and claim the package afterwards with `inOrg` for `orgId`.
 */
export async function resolveSharePackage(
  tokenHash: string,
  base: Db = appDb,
): Promise<SharedPackage | null> {
  const [row] = await base
    .select({
      packageId: sql<string>`package_id`,
      orgId: sql<string>`package_org_id`,
    })
    .from(sql`resolve_share_package(${tokenHash})`);
  return row ?? null;
}
