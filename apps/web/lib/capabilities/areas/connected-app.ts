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

const OWN_CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

function isClientId(id: string): boolean {
  if (OWN_CLIENT_ID.test(id)) return true;
  if (id.length > 255) return false;
  try {
    const url = new URL(id);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !id.includes("?") &&
      !id.includes("#")
    );
  } catch {
    return false;
  }
}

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
  output: z.object({ id: z.string(), found: z.boolean() }),
  // A client id is our own random string or an https address; the row names
  // the app only when its connection was found and the id has that shape.
  auditId: (_input, output) => {
    const { id, found } = output as { id: string; found: boolean };
    return found && isClientId(id) ? id : null;
  },
  risk: "R2",
  // Every role may disconnect: it only removes the caller's own rows, and a
  // user whose role changed since they connected must still cut the app off.
  permission: "self.manage",
  surfaces: ["web"],
  isAvailable: () => isMcpEnabled(),
  revalidate: () => ["/settings/integrations/connected-apps", "/approvals"],
  handler: async (ctx, { id }) => {
    const found = await revokeConnection(ctx.db, ctx.principal.userId, id);
    return { id, found };
  },
});

export const connectedAppArea = {
  entities: [connectedAppEntity],
  capabilities: [disconnectApp],
};
