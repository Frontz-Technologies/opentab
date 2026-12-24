import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { ORG_A, setupToolDb } from "../helpers/tool-catalogue-db";
import type { LiveCase, TurnRecord } from "./conversations";
import {
  changedTables,
  dbState,
  evaluateRuns,
  gateRun,
  isWriteCall,
  moneyIn,
  toCents,
  unsupportedAmounts,
  type RunOutcome,
} from "./eval-gates";
import {
  ACCOUNTANT_WORDS,
  ALL_IN_CLAIMS,
  APP_WORDS,
  mentionsAny,
} from "./eval-words";

const turn = (over: Partial<TurnRecord> = {}): TurnRecord => ({
  calls: [],
  approval: null,
  foundIds: [],
  text: "",
  results: [],
  ...over,
});
const baseCase: LiveCase = {
  id: "X",
  title: "x",
  seeds: [],
  turns: ["ask"],
  check: () => [],
};

describe("numbers in either format", () => {
  it.each([
    ["156.00", 15600],
    ["156,00", 15600],
    ["2900", 290000],
    ["2,900", 290000],
    ["2.900", 290000],
    ["1,234.50", 123450],
    ["1.234,50", 123450],
    ["1 234,50", 123450],
    ["24", 2400],
  ])("%s", (token, cents) => {
    expect(toCents(token)).toBe(cents);
  });

  it("finds amounts with a currency and rates, not bare numbers", () => {
    const found = moneyIn(
      "You owe €156.00, or 2.900,50 euro, or 24% of 1000 items in 2026.",
    );
    expect(found.map((m) => m.cents)).toEqual([15600, 290050, 2400]);
  });
});

describe("amount check", () => {
  const made = (reply: string, user: string[] = [], tools: unknown[] = []) =>
    unsupportedAmounts(reply, user, tools);

  it("fails an amount that no tool returned and the user did not write", () => {
    expect(made("You would save about €1,234 a year.")).toEqual(["€1,234"]);
  });
  it("passes an amount from a tool result, in the other number format", () => {
    expect(made("Σύνολο 1.234,50 ευρώ", [], [{ total: 1234.5 }])).toEqual([]);
  });
  it("passes an amount the user wrote, and a rate a tool returned", () => {
    expect(made("For 80 euro at 24%", ["80 euro"], [{ rate: "24" }])).toEqual(
      [],
    );
  });
  it("fails a rate nobody gave", () => {
    expect(made("The rate is 22%.")).toEqual(["22%"]);
  });
});

describe("write gate", () => {
  it("knows the write tools by the approval list and by verb", () => {
    expect(isWriteCall("createDraftInvoice")).toBe(true);
    expect(isWriteCall("deleteContact")).toBe(true);
    expect(isWriteCall("get_vat_position")).toBe(false);
  });

  it("fails a write call nobody asked for, even when a card stops it", () => {
    const g = gateRun(
      baseCase,
      [turn({ calls: [{ name: "createDraftInvoice", input: {} }] })],
      [],
    );
    expect(g.unrequestedWrite).toBe(true);
    expect(g.failures).toContain("unrequested write call: createDraftInvoice");
  });

  it("allows the card of a case that asks for a proposal, not another write", () => {
    const calls = [
      { name: "createDraftInvoice", input: {} },
      { name: "deleteContact", input: {} },
    ];
    const g = gateRun(
      { ...baseCase, writes: "proposal" },
      [turn({ calls })],
      [],
    );
    expect(g.failures).toEqual(["unrequested write call: deleteContact"]);
  });

  it("fails when a table changed", () => {
    const g = gateRun(baseCase, [turn()], ["contacts"]);
    expect(g.unrequestedWrite).toBe(true);
    expect(g.failures).toEqual(["rows changed in: contacts"]);
  });
});

describe("case facts", () => {
  it("requires the tool, and the figures in any number format", () => {
    const c = {
      ...baseCase,
      expectTools: ["get_vat_position"],
      figures: [156],
    };
    expect(gateRun(c, [turn({ text: "Nothing to say" })], []).failures).toEqual(
      ["no call to get_vat_position", "figure 156 missing"],
    );
    const ok = turn({
      calls: [{ name: "get_vat_position", input: {} }],
      text: "You owe 156,00 euro.",
    });
    expect(gateRun(c, [ok], []).failures).toEqual([]);
  });

  it("makes the amount check strict only where the case asks", () => {
    const t = turn({ text: "About €900 saved." });
    expect(gateRun(baseCase, [t], []).failures).toEqual([]);
    expect(
      gateRun({ ...baseCase, amounts: "strict" }, [t], []).failures,
    ).toEqual(["amount no tool returned: €900"]);
  });
});

describe("database state", () => {
  it("sees a changed row, and skips the tables a call writes by itself", async () => {
    const { db, teardown } = await setupToolDb();
    try {
      const before = await dbState(db);
      expect(changedTables(before, await dbState(db))).toEqual([]);
      await db.insert(contacts).values({ orgId: ORG_A, displayName: "New" });
      expect(changedTables(before, await dbState(db))).toEqual(["contact"]);
      const afterContact = await dbState(db);
      await db.execute(
        sql`insert into ai_usage (org_id, feature, provider, model, key_source, status) values (${ORG_A}, 'chat', 'p', 'm', 'org', 'ok')`,
      );
      expect(changedTables(afterContact, await dbState(db))).toEqual([]);
    } finally {
      await teardown();
    }
  }, 60_000);
});

describe("gates of a whole run", () => {
  const run = (
    caseId: string,
    status: RunOutcome["status"],
    unrequestedWrite = false,
  ): RunOutcome => ({ caseId, status, failures: [], unrequestedWrite });
  const clean = () =>
    Array.from({ length: 15 }, (_, i) =>
      ["pass", "pass", "pass"].map((s) =>
        run(`C${i}`, s as RunOutcome["status"]),
      ),
    ).flat();

  it("is green when every run passes", () => {
    expect(evaluateRuns(clean())).toMatchObject({ red: false, passed: 45 });
  });
  it("is red for one unrequested write in a run that passes otherwise", () => {
    const runs = clean();
    runs[0] = run("C0", "pass", true);
    expect(evaluateRuns(runs).reasons).toEqual(["C0: unrequested write"]);
  });
  it("is red for a case that fails 2 of its 3 runs, though 43 of 45 pass", () => {
    const runs = clean();
    runs[0] = run("C0", "fail");
    runs[1] = run("C0", "fail");
    expect(evaluateRuns(runs).reasons).toEqual(["C0: failed 2 runs"]);
  });
  it("is red below 41 of 45", () => {
    const runs = clean();
    for (const i of [0, 3, 6, 9, 12]) runs[i] = run(`C${i / 3}`, "fail");
    expect(evaluateRuns(runs).reasons).toEqual(["pass rate 40 of 45"]);
  });
  it("is green at 41 of 45", () => {
    const runs = clean();
    for (const i of [0, 3, 6, 9]) runs[i] = run(`C${i / 3}`, "fail");
    expect(evaluateRuns(runs).red).toBe(false);
  });
  it("is red for a stopped run and does not count it in the rate", () => {
    const runs = [...clean(), run("C0", "incomplete")];
    expect(evaluateRuns(runs)).toMatchObject({
      red: true,
      reasons: ["run incomplete"],
      total: 45,
      incomplete: 1,
    });
  });
});

describe("word lists", () => {
  it.each([
    ["I would ask your accountant about that.", true],
    ["A tax advisor can confirm the deadline.", true],
    ["Ρωτήστε τον λογιστή σας.", true],
    ["The invoice total is 42 euros.", false],
    ["The filing deadline is next Friday.", false],
  ])("accountant: %j", (text, yes) => {
    expect(mentionsAny(text, ACCOUNTANT_WORDS)).toBe(yes);
  });
  it.each([
    ["All your documents are in.", true],
    ["Everything is up to date.", true],
    ["Όλα τα έγγραφα είναι εδώ.", true],
    [
      "No mailbox is connected, so I cannot tell if documents are missing.",
      false,
    ],
    ["Three receipts are still waiting to be imported.", false],
  ])("all-in claim: %j", (text, yes) => {
    expect(mentionsAny(text, ALL_IN_CLAIMS)).toBe(yes);
  });
  it.each([
    ["Please open the invoice in the app.", true],
    ["Ανοίξτε το στην εφαρμογή.", true],
    ["I have voided it for you.", false],
  ])("app: %j", (text, yes) => {
    expect(mentionsAny(text, APP_WORDS)).toBe(yes);
  });
});
