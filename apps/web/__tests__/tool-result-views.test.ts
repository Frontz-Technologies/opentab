import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { catalogueTools, runCatalogueTool } from "@/lib/tool-catalogue";
import { TOOL_CARDS } from "@/components/ai/tool-results";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  ORG_A,
  type TestDb,
} from "./helpers/tool-catalogue-db";

// A tool that renames or drops a field fails here, not in a user's chat.
describe("result card contract", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const c = await addContact(db, ORG_A, "Client");
    await addInvoice(db, {
      orgId: ORG_A,
      contactId: c,
      issueDate: "2026-07-01",
      status: S.SENT,
      total: "120.00",
      dueDate: "2026-07-10",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  it("only names tools that exist", () => {
    const names = new Set(catalogueTools.map((t) => t.name));
    for (const name of Object.keys(TOOL_CARDS)) expect(names).toContain(name);
  });

  it.each(Object.keys(TOOL_CARDS))(
    "%s output parses with its card view",
    async (name) => {
      const output = await runCatalogueTool(name, ctxFor(db, ORG_A), {
        period: "this_year",
      });
      expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
    },
  );
});
