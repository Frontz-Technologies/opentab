import type { Db } from "@opentab/db";
import { applyLocked } from "@/lib/inbox/apply";
import { withOrgLock } from "@/lib/inbox/lock";

/** The write path as the engine tests call it: the turn, then the write. */
export const applyReconciled = (
  db: Db,
  orgId: string,
  doc: Parameters<typeof applyLocked>[2],
  options: Parameters<typeof applyLocked>[3],
) => withOrgLock(orgId, () => applyLocked(db, orgId, doc, options));
