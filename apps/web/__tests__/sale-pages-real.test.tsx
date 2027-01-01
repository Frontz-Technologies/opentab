import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  org: "",
  exec: undefined as undefined | ((n: string, i: unknown) => Promise<unknown>),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRate: vi.fn(),
  isCurrencySupported: (c: string) => c === "EUR",
}));
// The capability reads in its own short scope; the test database stands in for the pool.
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        h.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The page's own capability call, run for real on the test database.
vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  todayFor: () => "2026-12-10",
}));
vi.mock("@/lib/web-context", async (original) => ({
  ...(await original<typeof import("@/lib/web-context")>()),
  runAction: (n: string, i: unknown) => h.exec!(n, i),
  contextForWeb: async () => ({}),
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test" },
    org: { id: h.org, defaultCurrency: "EUR", countryCode: "GR" },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (k: string) => k,
}));
vi.mock("next/navigation", () => ({ notFound: h.notFound, redirect: vi.fn() }));
vi.mock("@/lib/country", async (original) => ({
  ...(await original<object>()),
  enabledIntegrations: async () => [],
  getCountryProvider: () => ({ code: "GR", integrations: [] }),
}));
vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<object>()),
  isDirectSubmissionEnabled: () => false,
}));

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contacts,
  documentLinks,
  documents,
  jobOutbox,
  organisations,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import { QUEUE } from "@/lib/jobs";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import InvoicesPage from "@/app/(app)/invoices/page";
import InvoiceDetailPage from "@/app/(app)/invoices/[id]/page";
import CreditNoteDetailPage from "@/app/(app)/credit-notes/[id]/page";
import { SaleList } from "@/app/(app)/invoices/sale-list";
import { SaleListPage } from "@/app/(app)/invoices/sale-list-page";
import { SaleDetailPage } from "@/app/(app)/invoices/[id]/sale-detail-page";
import { SaleDetailView } from "@/app/(app)/invoices/[id]/sale-detail-view";
import { SaleCreditPage } from "@/app/(app)/credit-notes/new/sale-credit-page";
import { SaleCreditForm } from "@/app/(app)/credit-notes/new/sale-credit-form";
import { PageHeader } from "@/components/layout/page-header";
import { ORG, ctxFor, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

const OTHER = randomUUID();
// The web surface is open here as the switch will open it.
const caps = ["invoice", "credit_note"].flatMap((k) =>
  documentKindCapabilities(k as "invoice", { surfaces: ["web"] }),
);
const execute = createExecutor(defineRegistry(documentArea.entities, caps));

let db: Db;
let teardown: () => Promise<void>;
let mine: string;
let theirs: string;
let contactA: string;

const draft = (contactId: string, name: string) => ({
  contactId,
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  lines: [
    {
      name,
      quantity: "1",
      unitPrice: "100",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});

/** Runs a capability as the organisation the page is read for. */
const as = (org: string, name: string, input: unknown) => {
  const c = ctxFor(db);
  return execute(name, input, {
    ...c,
    principal: { ...c.principal, orgId: org },
  });
};

/** Runs the async server component at the top of a returned tree. */
async function expand(
  node: unknown,
): Promise<{ type: unknown; props: Record<string, unknown> }> {
  const el = node as { type: unknown; props: unknown };
  const top = el.type === SaleListPage || el.type === SaleDetailPage;
  return (
    top ? (el.type as (p: unknown) => Promise<unknown>)(el.props) : node
  ) as never;
}

function find(
  node: unknown,
  type: unknown,
): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, type)).find(Boolean);
  const el = node as { type?: unknown; props?: { children?: unknown } } | null;
  if (!el || typeof el !== "object") return undefined;
  return el.type === type
    ? (el.props as never)
    : find(el.props?.children, type);
}

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  h.db = db;
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
  const [a, b] = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Client A" },
      { orgId: OTHER, displayName: "Client B" },
    ])
    .returning();
  await asRole(db as unknown as TestDatabase, "opentab_app");
  const made = async (org: string, contact: string, name: string) => {
    const r = (await as(org, "create_invoice", draft(contact, name))) as {
      ok: boolean;
      data: { id: string };
    };
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return r.data.id;
  };
  contactA = a.id;
  mine = await made(ORG, a.id, "Mine");
  theirs = await made(OTHER, b.id, "Theirs");
});
afterAll(async () => {
  await resetRole(db as unknown as TestDatabase);
  await teardown();
});
beforeEach(() => {
  h.org = ORG;
  h.notFound.mockClear();
  h.exec = (n, i) => as(h.org, n, i);
});

describe("the list on the real capability", () => {
  it("shows the rows of the session's organisation and not the other's", async () => {
    const page = await expand(
      await InvoicesPage({ searchParams: Promise.resolve({}) }),
    );
    const list = find(page, SaleList) as { rows: { id: string }[] };
    expect(list.rows.map((r) => r.id)).toStrictEqual([mine]);
    h.org = OTHER;
    const other = await expand(
      await InvoicesPage({ searchParams: Promise.resolve({}) }),
    );
    expect(
      (find(other, SaleList) as { rows: { id: string }[] }).rows.map(
        (r) => r.id,
      ),
    ).toStrictEqual([theirs]);
  });

  it("shows the last page for a page past the end", async () => {
    const page = await expand(
      await InvoicesPage({ searchParams: Promise.resolve({ page: "9" }) }),
    );
    expect((find(page, SaleList) as { rows: unknown[] }).rows).toHaveLength(1);
  });
});

describe("the detail on the real capability", () => {
  it("shows an invoice of the session's organisation", async () => {
    const view = await expand(
      await InvoiceDetailPage({ params: Promise.resolve({ id: mine }) }),
    );
    const found =
      find(view, SaleDetailView) ??
      (view.type === SaleDetailView ? view.props : undefined);
    expect((found as { sale: { id: string } }).sale.id).toBe(mine);
  });

  it("gives 404 for another organisation's id, an unknown id and a malformed id", async () => {
    for (const id of [theirs, randomUUID(), "not-a-uuid"]) {
      await expect(
        InvoiceDetailPage({ params: Promise.resolve({ id }) }).then(expand),
      ).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });
});

describe("the credit note detail on the real capability", () => {
  const credit = async () =>
    (await as(ORG, "create_credit_note", {
      ...draft(contactA, "Credit"),
      reason: "return",
    })) as { ok: boolean; data: { id: string } };

  it("renders the sale detail with the credit note when the switch is on", async () => {
    const { ok, data } = await credit();
    expect(ok).toBe(true);
    const view = await expand(
      await CreditNoteDetailPage({ params: Promise.resolve({ id: data.id }) }),
    );
    const found =
      find(view, SaleDetailView) ??
      (view.type === SaleDetailView ? view.props : undefined);
    expect((found as { sale: { id: string; kind: string } }).sale.id).toBe(
      data.id,
    );
    expect((found as { sale: { kind: string } }).sale.kind).toBe("credit_note");
  });

  it("gives 404 when the id is of the other kind", async () => {
    const { data } = await credit();
    await expect(
      CreditNoteDetailPage({ params: Promise.resolve({ id: mine }) }).then(
        expand,
      ),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(
      InvoiceDetailPage({ params: Promise.resolve({ id: data.id }) }).then(
        expand,
      ),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("gives 404 for another organisation's id and a malformed id", async () => {
    for (const id of [theirs, randomUUID(), "not-a-uuid"]) {
      await expect(
        CreditNoteDetailPage({ params: Promise.resolve({ id }) }).then(expand),
      ).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });
});

describe("the list address, on the real capability", () => {
  const listOf = async (params: Record<string, string>) =>
    expand(await InvoicesPage({ searchParams: Promise.resolve(params) }));

  it("shows the last page for a page number too large to count", async () => {
    const page = await listOf({ page: "99999999999999999999" });
    expect((find(page, SaleList) as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("keeps the search text in the key, so Back to a search shows its box again", async () => {
    const keyOf = (node: unknown): unknown => {
      const el = node as { type?: unknown; key?: unknown; props?: unknown };
      if (!el || typeof el !== "object") return undefined;
      if (el.type === SaleList) return el.key;
      const kids = (el.props as { children?: unknown } | undefined)?.children;
      return [kids].flat(9).map(keyOf).find(Boolean);
    };
    const plain = keyOf(await listOf({}));
    const searched = keyOf(await listOf({ q: "acme" }));
    expect(searched).not.toBe(plain);
    expect(String(searched)).toContain("acme");
  });
});

describe("what the pages learn from the real capability", () => {
  const run = async (name: string, input: unknown) => {
    const r = (await as(ORG, name, input)) as {
      ok: boolean;
      data: Record<string, unknown> & { id: string };
    };
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return r.data;
  };
  const newDraft = async (name: string) =>
    (await run("create_invoice", draft(contactA, name))).id;

  it("gives 404 for a deleted invoice", async () => {
    const id = await newDraft("Gone");
    await run("delete_invoice", { id });
    await expect(
      InvoiceDetailPage({ params: Promise.resolve({ id }) }).then(expand),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says whether a send job waits, on the page and in the list", async () => {
    const id = await newDraft("Queued");
    await run("issue_invoice", { id });
    const word = async () =>
      (
        (await run("search_invoices", {})) as unknown as {
          items: { id: string; copyStatus: string | null }[];
        }
      ).items.find((i) => i.id === id)!.copyStatus;
    expect((await run("get_invoice", { id })).sendWaiting).toBe(false);
    expect(await word()).toBeNull();
    await inOrg({ orgId: ORG } as never, (tx) =>
      (tx as Db).insert(jobOutbox).values({
        orgId: ORG,
        queue: QUEUE.SEND_DOCUMENT,
        payload: { orgId: ORG, documentId: id, task: "send" },
      }),
    );
    expect((await run("get_invoice", { id })).sendWaiting).toBe(true);
    expect(await word()).toBe("pending");
  });

  it("tells the invoice, not only the credit note, that a credit link has no amount", async () => {
    const id = await newDraft("Credited");
    await run("issue_invoice", { id });
    const cn = await run("create_credit_note", {
      ...draft(contactA, "Credit"),
      reason: "return",
    });
    await inOrg({ orgId: ORG } as never, (tx) =>
      (tx as Db).insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: cn.id,
        toDocumentId: id,
        amount: null,
      }),
    );
    const notices = (await run("get_invoice", { id })).notices as string[];
    expect(notices).toContain("credit_amount_unknown");
  });
});

describe("the new credit note page on the real capability", () => {
  const run = async (name: string, input: unknown) => {
    const r = (await as(ORG, name, input)) as {
      ok: boolean;
      data: Record<string, unknown> & { id: string };
    };
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return r.data;
  };
  const newInvoice = async (name: string, unitPrice: string) => {
    const d = await run("create_invoice", {
      contactId: contactA,
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      lines: [
        {
          name,
          quantity: "1",
          unitPrice,
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    });
    return d.id;
  };
  const pageOf = async (invoiceId?: string, role?: "accountant") => {
    const s = await getSession();
    if (!s) throw new Error("no session");
    return SaleCreditPage({ session: role ? { ...s, role } : s, invoiceId });
  };
  /** Every string in the tree, so a message key can be looked for. */
  const text = (node: unknown): string => {
    if (node == null) return "";
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map(text).join("");
    return text((node as { props?: { children?: unknown } }).props?.children);
  };

  it("case 10: a cancelled invoice gives the cancelled text and no form", async () => {
    const id = await newInvoice("Cancelled", "100");
    await run("issue_invoice", { id });
    await run("void_invoice", { id });
    const page = await pageOf(id);
    expect(text(page)).toContain("creditTargetVoid");
    expect(find(page, SaleCreditForm)).toBeUndefined();
  });

  it("case 11: a draft invoice gives the draft text", async () => {
    const id = await newInvoice("Draft target", "100");
    const page = await pageOf(id);
    expect(text(page)).toContain("creditDraft");
    expect(find(page, SaleCreditForm)).toBeUndefined();
  });

  it("case 11: a fully credited invoice gives the fully credited text", async () => {
    const id = await newInvoice("Full target", "100");
    await run("issue_invoice", { id });
    const cn = await run("create_credit_note", {
      ...draft(contactA, "Credit"),
      reason: "return",
    });
    await run("issue_credit_note", { id: cn.id });
    await inOrg({ orgId: ORG } as never, (tx) =>
      (tx as Db).insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: cn.id,
        toDocumentId: id,
        amount: "124.00",
      }),
    );
    const page = await pageOf(id);
    expect(text(page)).toContain("CREDIT_FULLY_CREDITED");
    expect(find(page, SaleCreditForm)).toBeUndefined();
  });

  it("an issued invoice gives the form with what is left to credit", async () => {
    const id = await newInvoice("Issued", "200");
    await run("issue_invoice", { id });
    const page = await pageOf(id);
    const form = find(page, SaleCreditForm) as {
      invoice: { id: string; left: string };
    };
    expect(form.invoice.id).toBe(id);
    expect(form.invoice.left).toBe("248.00");
    const header = find(page, PageHeader) as { heading: string };
    expect(header.heading).toBe("addCreditNote");
  });

  it("an invoice issued elsewhere gives the issued-elsewhere text and no form", async () => {
    const id = await newInvoice("Elsewhere", "100");
    await run("issue_invoice", { id });
    await inOrg({ orgId: ORG } as never, (tx) =>
      (tx as Db)
        .update(documents)
        .set({ issuer: "external", seriesId: null })
        .where(eq(documents.id, id)),
    );
    const page = await pageOf(id);
    expect(text(page)).toContain("issuedElsewhere");
    expect(find(page, SaleCreditForm)).toBeUndefined();
  });

  it("case 24: a reader is redirected to /credit-notes", async () => {
    const redirectMock = vi.mocked(redirect);
    redirectMock.mockClear();
    await pageOf(undefined, "accountant");
    expect(redirectMock).toHaveBeenCalledWith("/credit-notes");
  });

  it("case 25: another organisation's id and a malformed id give notFound", async () => {
    for (const id of [theirs, "not-a-uuid"]) {
      await expect(pageOf(id)).rejects.toThrow("NEXT_NOT_FOUND");
    }
  });

  it("no invoiceId gives the choose-invoice text", async () => {
    const page = await pageOf(undefined);
    expect(text(page)).toContain("chooseInvoice");
  });
});
