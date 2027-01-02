import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { cleanQueryErrors } from "@opentab/db/query-error";
import { appDb } from "./pool";

/** The package behind a share link, as the routing keys of its organisation. */
export type SharedPackage = { packageId: string; orgId: string };

/**
 * The one lookup without a scope: a visitor has no organisation yet. Read the
 * package with `inOrg` afterwards.
 */
export async function resolveSharePackage(
  tokenHash: string,
  base: Db = appDb,
): Promise<SharedPackage | null> {
  const [row] = await cleanQueryErrors(async () =>
    base
      .select({
        packageId: sql<string>`package_id`,
        orgId: sql<string>`package_org_id`,
      })
      .from(sql`resolve_share_package(${tokenHash})`),
  );
  return row ?? null;
}
