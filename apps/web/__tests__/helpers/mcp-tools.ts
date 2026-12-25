import { vi } from "vitest";
import {
  buildContext,
  registerCapabilityTools,
  type Registry,
} from "@/lib/capabilities";
import type { Role } from "@/lib/permissions";

const ORG = "11111111-1111-4111-8111-111111111111";
const stubDb = {
  transaction: (fn: (tx: unknown) => unknown) =>
    fn({ execute: async () => [] }),
} as never;

/** A context on `channel`; with no `db` the database is a stub that opens a transaction and reads nothing. */
export function ctxOn(
  channel: "mcp" | "agent",
  role: Role = "owner",
  db: unknown = stubDb,
) {
  return buildContext({
    principal: { orgId: ORG, userId: "user", role, demo: false },
    channel,
    // The gate refuses a channel with an actor that does not pair with it.
    actor:
      channel === "mcp"
        ? { kind: "mcp_client", clientId: "client-1" }
        : { kind: "agent", threadId: null },
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: "en",
    db: db as never,
  });
}

type Registered = {
  config: Record<string, any>;
  handler: (args: unknown) => Promise<any>;
};

/** The tools the MCP adapter registers, and a way to call them. */
export function serveTools(ctx: ReturnType<typeof ctxOn>, from?: Registry) {
  const registered = new Map<string, Registered>();
  const server = {
    registerTool: vi.fn(
      (name: string, config: Record<string, any>, handler: any) => {
        registered.set(name, { config, handler });
      },
    ),
  };
  registerCapabilityTools(server as never, ctx, from);
  const call = async (name: string, args: unknown) => {
    const res = await registered.get(name)!.handler(args);
    return { res, body: JSON.parse(res.content[0].text) };
  };
  return { registered, call, names: [...registered.keys()] };
}
