import type { Db } from "@opentab/db";
import type { FileScope } from "@/lib/files";
import { inOrg } from "@/lib/tenancy";

/** What an org job gets: one transaction per call, as `opentab_app` with RLS on. */
export const orgScope =
  (db: unknown, orgId: string): FileScope =>
  (fn) =>
    inOrg({ orgId }, fn, { base: db as Db });
