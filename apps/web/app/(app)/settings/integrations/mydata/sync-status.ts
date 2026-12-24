import { getSession } from "@/lib/session";
import { getSyncStatus } from "@/lib/country/providers/gr/integrations/mydata";

/** Everyone in the organisation may see the sync status; it is read only. */
export async function getMyDataSyncStatus() {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  return getSyncStatus(session.org.id);
}
