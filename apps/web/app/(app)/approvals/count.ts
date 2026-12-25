import "server-only";
import { runAction } from "@/lib/capabilities";
import { isMcpEnabled } from "@/lib/mcp";

/** How many suggestions of connected apps wait for the user; no query while connected apps are off. */
export async function openApprovals(): Promise<number> {
  if (!isMcpEnabled()) return 0;
  const r = await runAction("list_proposals", { limit: 1 });
  return r.ok ? r.data.total : 0;
}
