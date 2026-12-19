"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { isMcpEnabled, revokeConnection } from "@/lib/mcp";
import { createLogger } from "@/lib/logging";

const log = createLogger("mcp");

const disconnectSchema = z.object({ clientId: z.string().min(1).max(2048) });

export type DisconnectResult = { ok: true } | { ok: false; error: string };

/**
 * Ends one connected app for the signed-in user; the user comes from the
 * session, never the input. Disconnecting an app that is already gone succeeds.
 */
export async function disconnectApp(input: unknown): Promise<DisconnectResult> {
  if (!isMcpEnabled()) return { ok: false, error: "notAvailable" };
  // Every role may disconnect: it only removes the caller's own rows, and a
  // user whose role changed since they connected must still cut the app off.
  const principal = await authorize("self.manage");
  if (!principal) return { ok: false, error: FORBIDDEN };
  const parsed = disconnectSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  try {
    await revokeConnection(db, principal.userId, parsed.data.clientId);
  } catch (e) {
    log.error("disconnect failed", {
      error: e instanceof Error ? e.message : String(e),
    });
    return { ok: false, error: "failed" };
  }
  revalidatePath("/settings/integrations/connected-apps");
  return { ok: true };
}
