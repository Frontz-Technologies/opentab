import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { z } from "zod";
import { asSchema } from "ai";
import { count, max } from "drizzle-orm";
import {
  invoices,
  creditNotes,
  contacts,
  activities,
  connectorSyncStates,
} from "@opentab/db/schema";
import {
  catalogueTools,
  agentTools,
  runCatalogueTool,
} from "./helpers/tool-catalogue-db";
import { setSharedDb } from "./helpers/shared-db-mock";
import { untrustedText } from "@/lib/security";
import {
  defineCapability,
  defineEntity,
  defineRegistry,
  createExecutor,
  createGenericTools,
  readRegistry,
} from "@/lib/capabilities";
import { metaSchema } from "@/lib/capabilities/areas/insights/meta";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

// `listExceptions` reads the global db; point it at the test database.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);

describe("tool catalogue", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let aInvoiceId: string;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    setSharedDb(db);
    const c = await addContact(db, ORG_A, "Alpha Secret");
    aInvoiceId = await addInvoice(db, {
      orgId: ORG_A,
      contactId: c,
      contactName: "Alpha Secret",
      issueDate: "2026-07-01",
      dueDate: "2026-07-02",
      status: S.SENT,
      total: "123.00",
    });
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("registers read-only tools with unique snake_case names", () => {
    const names = catalogueTools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of catalogueTools) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)+$/);
      expect(t.effect).toBe("read");
      expect(t.risk).toBe("R0");
    }
  });

  it("accepts an empty input for every tool and validates the output", async () => {
    for (const t of catalogueTools) {
      const out = await runCatalogueTool(t.name, ctxFor(db, ORG_A), {});
      expect(t.output.safeParse(out).success).toBe(true);
      const meta = metaSchema.parse((out as { meta: unknown }).meta);
      expect(meta.currency).toBe("EUR");
      expect(meta.asOf).toBe("2026-07-15T12:00:00.000Z");
    }
  });

  it("does not let input change the organisation", async () => {
    const smuggled = { orgId: ORG_A, userId: "x", role: "owner" };
    for (const t of catalogueTools) {
      await expect(
        runCatalogueTool(t.name, ctxFor(db, ORG_B), smuggled),
      ).rejects.toThrow("invalid_input");
      const out = await runCatalogueTool(t.name, ctxFor(db, ORG_B), {});
      const text = JSON.stringify(out);
      expect(text).not.toContain("Alpha Secret");
      expect(text).not.toContain(aInvoiceId);
    }
  });

  it("does not write to the database", async () => {
    const snapshot = async () => ({
      inv: await db
        .select({ n: count(), u: max(invoices.updatedAt) })
        .from(invoices),
      cn: await db.select({ n: count() }).from(creditNotes),
      co: await db
        .select({ n: count(), u: max(contacts.updatedAt) })
        .from(contacts),
      ac: await db.select({ n: count() }).from(activities),
    });
    const before = await snapshot();
    for (const t of catalogueTools) {
      await runCatalogueTool(t.name, ctxFor(db, ORG_A), {});
    }
    expect(await snapshot()).toEqual(before);
  });

  it("reports lastSynced as the oldest successful sync, or null", async () => {
    const ctx = ctxFor(db, ORG_A);
    const read = async () =>
      (
        (await runCatalogueTool("list_unpaid_invoices", ctx, {})) as {
          meta: { lastSynced: string | null };
        }
      ).meta.lastSynced;
    expect(await read()).toBeNull();
    await db.insert(connectorSyncStates).values([
      {
        orgId: ORG_A,
        connector: "a",
        lastSuccessAt: new Date("2026-07-10T08:00:00Z"),
      },
      {
        orgId: ORG_A,
        connector: "b",
        lastSuccessAt: new Date("2026-07-12T08:00:00Z"),
      },
      { orgId: ORG_A, connector: "c", lastSuccessAt: null },
      {
        orgId: ORG_B,
        connector: "d",
        lastSuccessAt: new Date("2020-01-01T00:00:00Z"),
      },
    ]);
    expect(await read()).toBe("2026-07-10T08:00:00.000Z");
  });

  describe("executor guards on queries", () => {
    const insight = defineEntity({
      name: "insight",
      title: "Insight",
      description: "x",
      singleton: true,
    });
    const ctx = () => ({
      ...ctxFor(db, ORG_A),
      channel: "agent" as const,
      actor: { kind: "agent" as const, threadId: null },
    });
    const fake = (
      output: unknown,
      schema: z.ZodType = z.object({ a: z.string() }),
      handler?: () => Promise<never>,
    ) =>
      createExecutor(
        defineRegistry(
          [insight],
          [
            defineCapability({
              name: "get_fake_thing",
              entity: "insight",
              operation: "act",
              action: "get_fake_thing",
              target: "entity",
              effect: "read",
              risk: "R0",
              permission: "books.read",
              surfaces: ["web", "agent", "mcp"],
              title: "Fake",
              description: "Fake",
              input: z.object({ n: z.number().optional() }),
              output: schema,
              handler: handler ?? (async () => output as never),
            }),
          ],
        ),
      );

    it("hides the text of an unexpected handler error", async () => {
      const result = await fake(null, z.object({ a: z.string() }), async () => {
        throw new Error(`Failed query: select * from invoice params: ${ORG_A}`);
      })("get_fake_thing", {}, ctx());
      expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
      if (result.ok) throw new Error("expected a failure");
      expect(result.error.message).not.toMatch(/select|invoice|params/i);
      expect(result.error.message).not.toContain(ORG_A);
    });

    it("rejects invalid input before running the handler", async () => {
      const result = await fake({ a: "x" })(
        "get_fake_thing",
        { n: "no" },
        ctx(),
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    });

    it("rejects output that breaks the schema", async () => {
      const result = await fake({ a: 1 })("get_fake_thing", {}, ctx());
      expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    });

    it("rejects an unsanitized untrusted string", async () => {
      const result = await fake(
        { a: "[x](http://y.z)" },
        z.object({ a: untrustedText(80) }),
      )("get_fake_thing", {}, ctx());
      expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    });

    it("rejects output over 32 KB", async () => {
      const result = await fake({ a: "x".repeat(40_000) })(
        "get_fake_thing",
        {},
        ctx(),
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "output_too_large" },
      });
    });

    it("fails for an unknown tool name", async () => {
      const result = await fake({ a: "x" })("nope", {}, ctx());
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    });
  });

  describe("the shared tools", () => {
    it("shows the model no org, user or role and returns what the executor returns", async () => {
      const ctx = {
        ...ctxFor(db, ORG_A),
        channel: "agent" as const,
        actor: { kind: "agent" as const, threadId: null },
      };
      const sdk = createGenericTools(ctx, readRegistry) as Record<
        string,
        {
          inputSchema: Parameters<typeof asSchema>[0];
          execute: (input: unknown) => Promise<unknown>;
        }
      >;
      expect(Object.keys(sdk).sort()).toEqual([
        "describe",
        "get",
        "report",
        "search",
      ]);
      const shown = JSON.stringify(
        await asSchema(sdk.report.inputSchema).jsonSchema,
      );
      expect(shown).not.toMatch(/orgId|userId|role/);
      for (const t of catalogueTools) {
        expect(
          await sdk.report.execute({
            entity: "insight",
            action: t.name,
            input: {},
          }),
        ).toEqual(await runCatalogueTool(t.name, ctx, {}));
      }
      // A refused input is an answer the model can correct, not a throw.
      expect(
        await sdk.report.execute({
          entity: "insight",
          action: "list_top_clients",
          input: { limit: 99 },
        }),
      ).toMatchObject({ error: { code: "invalid_input" } });
    });
  });
});
