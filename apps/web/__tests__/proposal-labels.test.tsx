import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { NextIntlClientProvider } from "next-intl";
import { organisations, proposals } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { ProposalFields } from "@/components/ai/proposal-fields";
import { buildContext, propose } from "@/lib/capabilities";
import el from "../messages/el.json";
import en from "../messages/en.json";
import es from "../messages/es.json";
import { ORG, USER, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);

// The rate look-up opens its own scope: give it the test db.
let db: Db;
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) => real.inOrg(who, fn, { ...options, base: db }),
  };
});

type Diff = Parameters<typeof ProposalFields>[0]["diff"];
let diff: Diff;
let teardown: () => Promise<void>;

/** The stored diff of a paid bill that names no supplier: it carries a notice, a tax and a payment. */
beforeAll(async () => {
  const made = await setupDb();
  teardown = made.teardown;
  db = made.db;
  setSharedDb(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
  const asked = await propose(
    buildContext({
      principal: { orgId: ORG, userId: USER, role: "owner", demo: false },
      channel: "agent",
      actor: { kind: "agent", threadId: null },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "en",
      now: () => new Date("2026-12-10T12:00:00Z"),
      db,
    }),
    "create_bill",
    {
      issueDate: "2026-12-01",
      paidOn: "2026-12-03",
      currencyCode: "EUR",
      pricesIncludeTax: false,
      lines: [
        {
          name: "Paper",
          quantity: "1500",
          unitPrice: "1",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    },
  );
  if (asked.status !== "pending") throw new Error(JSON.stringify(asked));
  const [row] = await db
    .select()
    .from(proposals)
    .where(eq(proposals.id, asked.id));
  diff = Object.fromEntries(
    Object.entries(row.diff as Diff).filter(([k]) => !k.startsWith("_")),
  );
}, 60_000);
afterAll(async () => {
  await teardown();
});

/** What a person reads on the card, tags removed. */
function card(locale: string, messages: object, over: Diff = diff) {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages as never}>
      <ProposalFields
        diff={over}
        ctx={{ numberFormat: "eu", dateFormat: "DD/MM/YYYY" }}
        decided={false}
      />
    </NextIntlClientProvider>,
  );
  return { html, text: html.replace(/<[^>]+>/g, " ") };
}

describe("the words on a bill's card", () => {
  it.each([
    ["en", en],
    ["el", el],
    ["es", es],
  ])("%s: every field has a label and no code is shown", (locale, messages) => {
    const { html, text } = card(locale, messages);

    expect(html).not.toContain("<code");
    expect(text).not.toContain("supplier_missing");
  });

  it.each([
    ["el", el],
    ["es", es],
  ])(
    "%s: taxes and payments are not written in English",
    (locale, messages) => {
      const { text } = card(locale, messages);

      expect(text).not.toMatch(/\b(VAT|base|tax|active)\b/);
      expect(text).toContain("24%");
      expect(text).toContain("360,00");
    },
  );

  it("writes quantities and rates in the user's number format, uncut", () => {
    const { text } = card("en", en, {
      "lines.0.quantity": { before: null, after: "1.5000" },
      exchangeRate: { before: null, after: "0.000061234" },
    });

    expect(text).toMatch(/“\s*1,5\s*”/);
    expect(text).toContain("0,00006123");
  });
});
