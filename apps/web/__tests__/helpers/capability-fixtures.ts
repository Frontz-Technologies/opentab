import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { contacts, organisations, proposals, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { eq } from "drizzle-orm";
import {
  buildContext,
  createExecutor,
  defineCapability,
  defineEntity,
  defineRegistry,
  type Actor,
  type Capability,
  type ExecutionContext,
  type Surface,
} from "@/lib/capabilities";
import type { Role } from "@/lib/permissions";

// New ids in every test file: the *.pg.test.ts files run at once on one database.
export const ORG = randomUUID();
export const USER = randomUUID();

const contactEntity = defineEntity({
  name: "contact",
  title: "Contact",
  description: "A customer or supplier.",
  singleton: false,
});

export async function setupDb() {
  const { db, teardown } = await createTestDb();
  await db
    .insert(organisations)
    .values(
      testOrg({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" }),
    );
  // A key row names its user by foreign key.
  await db
    .insert(users)
    .values({ id: USER, email: "user@example.test", name: "User" });
  return { db: db as unknown as Db, teardown };
}

export async function contactCount(db: Db): Promise<number> {
  return (await db.select().from(contacts).where(eq(contacts.orgId, ORG)))
    .length;
}

export function ctxFor(
  db: Db,
  over: {
    role?: Role;
    channel?: Surface;
    actor?: Actor;
    idempotencyKey?: string | null;
    locale?: string;
    timeZone?: string;
    now?: () => Date;
  } = {},
): ExecutionContext {
  return buildContext({
    principal: {
      orgId: ORG,
      userId: over.channel === "job" ? null : USER,
      role: over.role ?? (over.channel === "job" ? "system" : "owner"),
      demo: false,
    },
    channel: over.channel,
    actor:
      over.actor ??
      (over.channel === "agent"
        ? { kind: "agent", threadId: null }
        : over.channel === "mcp"
          ? { kind: "mcp_client", clientId: "client-1" }
          : over.channel === "job"
            ? { kind: "system", job: "test" }
            : undefined),
    // Agent and MCP commands need a key; null leaves it out.
    idempotencyKey:
      over.idempotencyKey === undefined &&
      (over.channel === "agent" || over.channel === "mcp")
        ? randomUUID()
        : over.idempotencyKey,
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: over.locale ?? "en",
    timeZone: over.timeZone ?? "UTC",
    now: over.now ?? (() => new Date("2026-07-15T12:00:00Z")),
    db,
  });
}

/** Command that inserts one contact through `ctx.db`. */
export function createContactDef(over: Partial<Capability> = {}) {
  return {
    ...defineCapability({
      name: "create_contact",
      entity: "contact",
      operation: "create",
      effect: "write",
      title: "Create contact",
      description: "Creates a contact.",
      input: z.object({ name: z.string().min(1) }),
      output: z.object({ id: z.string() }),
      risk: "R1",
      permission: "books.write",
      surfaces: ["web", "agent", "mcp"],
      facts: async () => ({}),
      handler: async (ctx, input) => {
        const [row] = await ctx.db
          .insert(contacts)
          .values({ orgId: ctx.principal.orgId, displayName: input.name })
          .returning({ id: contacts.id });
        return { id: row.id };
      },
    }),
    ...over,
  } as Capability;
}

export function executorFor(...capabilities: Capability[]) {
  return createExecutor(defineRegistry([contactEntity], capabilities));
}

/** An approved proposal whose diff is the one a dry run of the input gives. */
export async function approvedAfterDryRun(
  execute: ReturnType<typeof executorFor>,
  db: Db,
  capability: string,
  ctx: ExecutionContext,
  input: unknown,
): Promise<ExecutionContext> {
  let diff = {};
  await execute(capability, input, ctx, {
    dryRun: true,
    onDiff: (d) => (diff = d),
  });
  return approved(db, capability, ctx, input, { diff });
}

/**
 * The context of an approved proposal: one pending row for this capability, as a
 * user would approve it. An agent or MCP write needs it, and a run claims it.
 */
export async function approved(
  db: Db,
  capability: string,
  ctx: ExecutionContext,
  input: unknown = {},
  over: Partial<typeof proposals.$inferInsert> = {},
): Promise<ExecutionContext> {
  const [row] = await db
    .insert(proposals)
    .values({
      orgId: ctx.principal.orgId,
      userId: ctx.principal.userId!,
      channel: ctx.channel === "mcp" ? "mcp" : "agent",
      actorKind: ctx.channel === "mcp" ? "mcp_client" : "agent",
      threadId: ctx.actor.kind === "agent" ? ctx.actor.threadId : null,
      mcpClientId: ctx.actor.kind === "mcp_client" ? ctx.actor.clientId : null,
      capability,
      input,
      diff: {},
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      ...over,
    })
    .returning({ id: proposals.id });
  return {
    ...ctx,
    approvalId: row.id,
    approvalRevision: 1,
    approvalBy: "user",
  };
}
