import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import type { ReactElement } from "react";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  countryIntegrationCredentials,
} from "@opentab/db/schema";

// The rate the first line of a new credit note starts with.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({}),
  todayFor: () => "2026-03-10",
}));

import NewCreditNotePage from "@/app/(app)/credit-notes/new/page";

describe("new credit note: the rate the first line starts with", () => {
  let teardown: () => Promise<void>;
  let seq = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  async function setup(opts: { taxSystem: boolean; rates?: string[] }) {
    const db = dbHolder.current;
    const [org] = await db
      .insert(organisations)
      .values({
        name: "Org",
        slug: `org-sr-${++seq}`,
        countryCode: "GR",
      })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({
        orgId: org.id,
        type: "client",
        classification: "business",
        displayName: "Client",
      })
      .returning();
    if (opts.taxSystem)
      await db.insert(countryIntegrationCredentials).values({
        orgId: org.id,
        countryCode: "GR",
        kind: "mydata",
        configJson: {},
        isActive: true,
      });
    let invoiceId: string | undefined;
    if (opts.rates) {
      const [inv] = await db
        .insert(invoices)
        .values({
          orgId: org.id,
          contactId: contact.id,
          contactName: "Client",
          invoiceNumber: `INV-SR-${seq}`,
          issueDate: "2026-03-01",
          currencyCode: "EUR",
        })
        .returning();
      invoiceId = inv.id;
      await db.insert(invoiceItems).values(
        opts.rates.map((taxRate, sortOrder) => ({
          invoiceId: inv.id,
          sortOrder,
          name: "Work",
          taxRate,
        })),
      );
    }
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: org.id,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
      },
    });
    return invoiceId;
  }

  async function startRate(invoiceId?: string) {
    const page = (await NewCreditNotePage({
      searchParams: Promise.resolve({ invoiceId }),
    })) as ReactElement<{ children: ReactElement[] }>;
    const form = (page.props.children as ReactElement[])[1] as ReactElement<{
      startRate: string;
    }>;
    return form.props.startRate;
  }

  it("takes the rate all lines of the invoice share", async () => {
    const id = await setup({ taxSystem: false, rates: ["13.00", "13"] });
    expect(await startRate(id)).toBe("13");
  });

  it("is empty when the lines of the invoice have two rates", async () => {
    const id = await setup({ taxSystem: false, rates: ["24", "13"] });
    expect(await startRate(id)).toBe("");
  });

  it("is the country's usual rate with no invoice and no tax system", async () => {
    await setup({ taxSystem: false });
    expect(await startRate()).toBe("24");
  });

  it("is the country's usual rate with no invoice, tax system or not", async () => {
    await setup({ taxSystem: true });
    expect(await startRate()).toBe("24");
  });
});
