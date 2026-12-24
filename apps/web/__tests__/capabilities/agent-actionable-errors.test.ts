import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { products } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { registry } from "@/lib/capabilities";
import { failureFor } from "@/lib/capabilities/tools/errors";
import { resolve } from "@/lib/capabilities/tools/resolve";
import { ORG_A, setupToolDb, type TestDb } from "../helpers/tool-catalogue-db";
import { agentCtx, callTool, toolsFor } from "../helpers/agent-tools";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

type Failed = {
  error: {
    code: string;
    message: string;
    issues?: { path: string }[];
    nextActions?: string[];
    schema?: { properties: Record<string, unknown> };
  };
};

const ctx = agentCtx();

describe("actionable tool errors (AC-7)", () => {
  it("names the call a capability error points to, never the capability name", () => {
    const cap = registry.get("set_expense_category_active")!;
    const failed = failureFor(ctx, cap, {
      code: "invalid_state",
      message: "The category is archived.",
      nextActions: ["set_expense_category_active", "no_such_capability"],
    });
    expect(failed.error.nextActions).toEqual([
      "act(expense_category, set_active)",
    ]);
    expect(JSON.stringify(failed)).not.toContain("set_expense_category_active");
  });

  it("shows the schema with a refused input", async () => {
    const tools = toolsFor(ctx);
    const failed = (await callTool(tools, "search", {
      entity: "contact",
      input: { query: 5 },
    })) as Failed;
    expect(failed.error.code).toBe("invalid_input");
    expect(failed.error.issues?.[0].path).toBe("query");
    expect(Object.keys(failed.error.schema!.properties)).toContain("query");
  });

  it("answers a wrong operation with the calls that work for the entity", () => {
    const found = resolve(ctx, "update", "expense_category");
    expect(found).toMatchObject({ error: { code: "invalid_input" } });
    expect(JSON.stringify(found)).toContain(
      "act(expense_category, set_active)",
    );
  });

  it("answers a wrong action with the actions of the entity", () => {
    const found = resolve(ctx, "act", "mailbox", "start");
    const message = (found as Failed).error.message;
    expect(message).toContain('"start"');
    expect(message).toContain("act(mailbox, set_enabled)");
  });

  it("calls an entity the user cannot use unknown, without naming it elsewhere", () => {
    const found = resolve(ctx, "update", "ai_settings") as Failed;
    expect(found.error.message).toContain('Unknown entity "ai_settings"');
    expect(found.error.message).toContain("contact");
    expect(found.error.message).not.toContain("update_ai_settings");
  });

  it("refuses an id for a record without one", async () => {
    const failed = (await callTool(toolsFor(ctx), "update", {
      entity: "invoice_numbering",
      id: "x",
      input: {},
    })) as Failed;
    expect(failed.error.message).toContain("takes no id");
  });
});

describe("a write before the approval gate exists", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let productId: string;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const { setSharedDb } = await import("../helpers/shared-db-mock");
    setSharedDb(db);
    const [row] = await db
      .insert(products)
      .values({ orgId: ORG_A, name: "Old", unitPrice: "5.00" })
      .returning({ id: products.id });
    productId = row.id;
  });
  afterAll(async () => {
    await teardown();
  });

  it("says it is not available yet and changes nothing", async () => {
    const tools = toolsFor(agentCtx("owner", db as unknown as Db));
    const failed = (await callTool(tools, "update", {
      entity: "product",
      id: productId,
      input: { name: "New" },
    })) as Failed;
    expect(failed.error.code).toBe("unavailable");
    expect(failed.error.message).toContain("not available yet");
    const [row] = await db
      .select()
      .from(products)
      .where(eq(products.id, productId));
    expect(row.name).toBe("Old");
  });

  it("runs a read through execute", async () => {
    const tools = toolsFor(agentCtx("owner", db as unknown as Db));
    const found = (await callTool(tools, "search", {
      entity: "contact",
      input: { query: "nobody" },
    })) as { contacts: unknown[] };
    expect(found.contacts).toEqual([]);
  });
});
