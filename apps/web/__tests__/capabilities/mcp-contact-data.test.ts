import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { contacts } from "@opentab/db/schema";
import { buildContext } from "@/lib/capabilities";
import { ORG_A, setupToolDb, type TestDb } from "../helpers/tool-catalogue-db";
import { serveTools } from "../helpers/mcp-tools";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

let db: TestDb;
let teardown: () => Promise<void>;
let twin: string;

const mcp = () =>
  serveTools(
    buildContext({
      principal: {
        orgId: ORG_A,
        userId: "33333333-3333-4333-8333-333333333333",
        role: "owner",
        demo: false,
      },
      channel: "mcp",
      actor: { kind: "mcp_client", clientId: "client-1" },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "en",
      db: db as never,
    }),
  );

beforeAll(async () => {
  ({ db, teardown } = await setupToolDb());
  const { setSharedDb } = await import("../helpers/shared-db-mock");
  setSharedDb(db);
  const rows = await db
    .insert(contacts)
    .values([
      {
        orgId: ORG_A,
        displayName: "Twin Co",
        city: "Chania",
        vatNumber: "123455666",
      },
      {
        orgId: ORG_A,
        displayName: "Twin Co",
        city: "Patras",
        vatNumber: "987654321",
      },
    ])
    .returning({ id: contacts.id });
  twin = rows[0].id;
}, 60_000);
afterAll(async () => teardown());

describe("contact data over MCP (AC-1.3)", () => {
  it("describes the contact search with the MCP text", async () => {
    const { body } = await mcp().call("describe", { entity: "contact" });
    const text = JSON.stringify(body);
    expect(text).toContain("ask the user for the full tax number");
    expect(text).not.toContain("taxIdEnd");
  });

  it("gives two equal names without city and without tax digits", async () => {
    const { res, body } = await mcp().call("search", {
      entity: "contact",
      input: { query: "twin co" },
    });
    expect(body.contacts).toHaveLength(2);
    const text = JSON.stringify(res);
    for (const leak of [
      "Chania",
      "Patras",
      "city",
      "taxIdEnd",
      "5666",
      "4321",
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it("refuses to read one contact", async () => {
    const { res, body } = await mcp().call("get", {
      entity: "contact",
      id: twin,
    });
    expect(res.isError).toBe(true);
    expect(body.error.code).toBe("invalid_input");
    expect(JSON.stringify(body)).not.toContain("Chania");
  });
});
