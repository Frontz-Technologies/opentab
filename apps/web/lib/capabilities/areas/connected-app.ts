import { z } from "zod";
import { isMcpEnabled, revokeConnection } from "@/lib/mcp";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";

const connectedAppEntity = defineEntity({
  name: "connected_app",
  title: "Connected app",
  description: "An app the signed-in user let connect through MCP.",
  singleton: false,
});

const disconnectApp = defineCapability({
  name: "disconnect_connected_app",
  entity: "connected_app",
  operation: "act",
  action: "disconnect",
  target: "record",
  effect: "write",
  title: "Disconnect a connected app",
  description:
    "Ends one connected app for the signed-in user. An app that is already gone counts as done.",
  // `id` is the app's client id; the user comes from the session.
  input: z.object({ id: z.string().min(1).max(2048) }).strict(),
  output: z.object({ id: z.string() }),
  risk: "R2",
  // Every role may disconnect: it only removes the caller's own rows, and a
  // user whose role changed since they connected must still cut the app off.
  permission: "self.manage",
  surfaces: ["web"],
  isAvailable: () => isMcpEnabled(),
  revalidate: () => ["/settings/integrations/connected-apps"],
  handler: async (ctx, { id }) => {
    await revokeConnection(ctx.db, ctx.principal.userId, id);
    return { id };
  },
});

export const connectedAppArea = {
  entities: [connectedAppEntity],
  capabilities: [disconnectApp],
};
