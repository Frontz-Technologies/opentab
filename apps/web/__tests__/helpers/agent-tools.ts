import type { Db } from "@opentab/db";
import { buildContext, createGenericTools } from "@/lib/capabilities";
import type { Role } from "@/lib/permissions";

/** An agent context; the tools that read nothing never touch `db`. */
export function agentCtx(role: Role = "owner", db: Db = {} as Db) {
  return buildContext({
    principal: {
      orgId: "11111111-1111-4111-8111-111111111111",
      userId: "33333333-3333-4333-8333-333333333333",
      role,
      demo: false,
    },
    channel: "agent",
    actor: { kind: "agent", threadId: null },
    countryCode: "GR",
    baseCurrency: "EUR",
    timeZone: "Europe/Athens",
    locale: "en",
    now: () => new Date("2026-07-15T12:00:00Z"),
    db,
  });
}

type Described = {
  description: string;
  execute: (args: unknown, opts: unknown) => Promise<unknown>;
};

/** The seven tools for a context, typed enough to call. */
export function toolsFor(ctx: ReturnType<typeof agentCtx>) {
  return createGenericTools(ctx) as Record<string, Described>;
}

export const callTool = (
  tools: Record<string, Described>,
  name: string,
  args: unknown,
) => tools[name].execute(args, {});
