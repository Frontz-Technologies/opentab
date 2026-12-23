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
  defineCatalogueTool,
  executeTool,
  runCatalogueTool,
  toAiSdkTools,
  metaSchema,
  ToolError,
} from "@/lib/tool-catalogue";
import { untrustedText } from "@/lib/security";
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
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

describe("tool catalogue", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let aInvoiceId: string;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    dbHolder.current = db;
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
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.annotations.openWorldHint).toBe(false);
    }
  });

  it("accepts an empty input for every tool and validates the output", async () => {
    for (const t of catalogueTools) {
      const out = await executeTool(t, ctxFor(db, ORG_A), {});
      expect(t.outputSchema.safeParse(out).success).toBe(true);
      const meta = metaSchema.parse((out as { meta: unknown }).meta);
      expect(meta.currency).toBe("EUR");
      expect(meta.asOf).toBe("2026-07-15T12:00:00.000Z");
    }
  });

  it("does not let input change the organisation", async () => {
    const smuggled = { orgId: ORG_A, userId: "x", role: "owner" };
    for (const t of catalogueTools) {
      const out = await executeTool(t, ctxFor(db, ORG_B), smuggled);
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
    for (const t of catalogueTools) await executeTool(t, ctxFor(db, ORG_A), {});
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

  describe("executeTool guards", () => {
    const fake = (
      output: unknown,
      schema: z.ZodObject = z.object({ a: z.string() }),
    ) =>
      defineCatalogueTool({
        name: "get_fake_thing",
        title: "Fake",
        description: "Fake",
        inputSchema: z.object({ n: z.number().optional() }),
        outputSchema: schema,
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
          idempotentHint: true,
        },
        handler: async () => output as never,
      });

    it("hides the text of an unexpected handler error", async () => {
      const leaky = defineCatalogueTool({
        name: "get_leaky_thing",
        title: "Leaky",
        description: "Leaky",
        inputSchema: z.object({}),
        outputSchema: z.object({ a: z.string() }),
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
          idempotentHint: true,
        },
        handler: async () => {
          throw new Error(
            `Failed query: select * from invoice params: ${ORG_A}`,
          );
        },
      });
      const err = (await executeTool(leaky, ctxFor(db, ORG_A), {}).catch(
        (e) => e,
      )) as ToolError;
      expect(err).toBeInstanceOf(ToolError);
      expect(err.code).toBe("failed");
      expect(err.message).not.toMatch(/select|invoice|params/i);
      expect(err.message).not.toContain(ORG_A);
    });

    it("rejects invalid input before running the handler", async () => {
      await expect(
        executeTool(fake({ a: "x" }), ctxFor(db, ORG_A), { n: "no" }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("rejects output that breaks the schema", async () => {
      await expect(
        executeTool(fake({ a: 1 }), ctxFor(db, ORG_A), {}),
      ).rejects.toMatchObject({ code: "invalid_output" });
    });

    it("rejects an unsanitized untrusted string", async () => {
      const t = fake(
        { a: "[x](http://y.z)" },
        z.object({ a: untrustedText(80) }),
      );
      await expect(executeTool(t, ctxFor(db, ORG_A), {})).rejects.toMatchObject(
        {
          code: "invalid_output",
        },
      );
    });

    it("rejects output over 32 KB", async () => {
      const t = fake({ a: "x".repeat(40_000) });
      await expect(executeTool(t, ctxFor(db, ORG_A), {})).rejects.toMatchObject(
        {
          code: "output_too_large",
        },
      );
    });

    it("fails for an unknown tool name", async () => {
      await expect(
        runCatalogueTool("nope", ctxFor(db, ORG_A), {}),
      ).rejects.toBeInstanceOf(ToolError);
    });
  });

  describe("AI SDK adapter", () => {
    it("shows the model no org, user or role and returns what executeTool returns", async () => {
      const ctx = ctxFor(db, ORG_A);
      const sdk = toAiSdkTools(catalogueTools, ctx) as Record<
        string,
        {
          inputSchema: Parameters<typeof asSchema>[0];
          execute: (input: unknown) => Promise<unknown>;
        }
      >;
      expect(Object.keys(sdk).sort()).toEqual(
        catalogueTools.map((t) => t.name).sort(),
      );
      for (const t of catalogueTools) {
        const shown = JSON.stringify(
          await asSchema(sdk[t.name].inputSchema).jsonSchema,
        );
        expect(shown).not.toMatch(/orgId|userId|role/);
        expect(await sdk[t.name].execute({})).toEqual(
          await executeTool(t, ctx, {}),
        );
      }
      await expect(
        sdk.list_top_clients.execute({ limit: 99 }),
      ).rejects.toBeInstanceOf(ToolError);
    });
  });
});
