import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, organisations, users } from "@opentab/db/schema";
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

export const ORG = "11111111-1111-4111-8111-111111111111";
export const USER = "33333333-3333-4333-8333-333333333333";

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
    .values({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" });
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
  } = {},
): ExecutionContext {
  return buildContext({
    principal: {
      orgId: ORG,
      userId: USER,
      role: over.role ?? "owner",
      demo: false,
    },
    channel: over.channel,
    actor: over.actor,
    // Agent and MCP commands need a key; null leaves it out.
    idempotencyKey:
      over.idempotencyKey === undefined &&
      (over.channel === "agent" || over.channel === "mcp")
        ? randomUUID()
        : over.idempotencyKey,
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: over.locale ?? "en",
    timeZone: "UTC",
    now: () => new Date("2026-07-15T12:00:00Z"),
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
