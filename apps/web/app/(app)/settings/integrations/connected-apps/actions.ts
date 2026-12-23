"use server";

import { runAction } from "@/lib/capabilities";

/** Ends one connected app of the signed-in user; `clientId` is the app. */
export async function disconnectApp(input: { clientId: string }) {
  return runAction("disconnect_connected_app", { id: input?.clientId });
}
