import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  auditEvents,
  contacts,
  documentLineTaxes,
  documents,
  fiscalPeriods,
  organisations,
  proposals,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createTools } from "@/lib/assistant/tools";
import {
  buildContext,
  createExecutor,
  createProposals,
  propose,
  registry,
  type ExecutionContext,
} from "@/lib/capabilities";
import type { Role } from "@/lib/permissions";
import { ORG, USER, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
// The rate look-up opens its own scope: give it the test db.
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

// The card's own actions run as the signed-in user: the web context below.
vi.mock("@/lib/capabilities/core/context", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities/core/context")>()),
  contextForWeb: async () => person(),
}));

const OTHER_ORG = randomUUID();

let db: Db;
let teardown: () => Promise<void>;
let client: string;

beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
  client = await contactIn(ORG, "Acme");
});
afterEach(async () => {
  await teardown();
});

async function contactIn(orgId: string, displayName: string) {
  const [row] = await db
    .insert(contacts)
    .values({ orgId, displayName, defaultPaymentTerms: 14 })
    .returning();
  return row.id;
}

function ctx(
  over: { role?: Role; orgId?: string; baseCurrency?: string } = {},
): ExecutionContext {
  return buildContext({
    principal: {
      orgId: over.orgId ?? ORG,
      userId: USER,
      role: over.role ?? "owner",
      demo: false,
    },
    channel: "agent",
    actor: { kind: "agent", threadId: null },
    countryCode: "GR",
    baseCurrency: over.baseCurrency ?? "EUR",
    locale: "en",
    now: () => new Date("2026-12-10T12:00:00Z"),
    db,
  });
}

/** The person's side of the card: the web, as a user. */
const person = (over: Parameters<typeof ctx>[0] = {}): ExecutionContext => ({
  ...ctx(over),
  channel: "web",
  actor: { kind: "user" },
});

const ITEMS = [{ name: "Design", quantity: 2, unitPrice: 50, taxRate: 24 }];

type Answer = {
  proposalId: string;
  status: string;
  error?: { code: string; message: string };
};

function run(
  input: Record<string, unknown> = {},
  over: Parameters<typeof ctx>[0] = {},
) {
  const tool = createTools(ctx(over), { role: "owner" }).createDraftInvoice;
  return tool.execute!(
    {
      contactId: client,
      issueDate: "2026-12-01",
      items: ITEMS,
      ...input,
    } as never,
    { toolCallId: "call-1", messages: [] } as never,
  ) as Promise<Answer>;
}

const invoices = () => db.select().from(documents);
const all = () => db.select().from(proposals);
const stored = async (id: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, id)))[0];
const diffOf = async (id: string) =>
  (await stored(id)).diff as Record<string, { after: unknown }>;

async function approve(id: string, by = person()) {
  const { runProposal } = createProposals(registry);
  return runProposal(by, { id, revision: (await stored(id)).revision });
}

const closePeriod = () =>
  db.insert(fiscalPeriods).values({
    orgId: ORG,
    startsOn: "2026-12-01",
    endsOn: "2026-12-31",
    closedAt: new Date("2026-12-09T00:00:00Z"),
  });

describe("createDraftInvoice asks before it saves a draft", () => {
  it("stores a proposal and saves no invoice", async () => {
    const result = await run({ notes: "Thank you", terms: "Net 14" });

    expect(result).toMatchObject({ status: "waiting_for_approval" });
    expect(await invoices()).toEqual([]);
    expect(await stored(result.proposalId)).toMatchObject({
      capability: "create_invoice",
      status: "pending",
    });
    const diff = await diffOf(result.proposalId);
    expect(diff.contact.after).toBe("Acme");
    expect(diff.status.after).toBe("draft");
    expect(diff.issueDate.after).toBe("2026-12-01");
    expect(diff.dueDate.after).toBe("2026-12-15");
    expect(diff.netTotal.after).toBe("100.00");
    expect(diff.vatTotal.after).toBe("24.00");
    expect(diff.payableTotal.after).toBe("124.00");
    expect(diff["lines.0.name"].after).toBe("Design");
  });

  it("asks also when the organisation runs writes alone", async () => {
    const tool = createTools(
      { ...ctx(), approvalMode: "auto" },
      { role: "owner" },
    ).createDraftInvoice;

    await tool.execute!(
      { contactId: client, issueDate: "2026-12-01", items: ITEMS } as never,
      { toolCallId: "call-auto", messages: [] } as never,
    );

    expect((await all())[0].status).toBe("pending");
    expect(await invoices()).toEqual([]);
  });

  it("uses the company's currency when none was said", async () => {
    await db
      .update(organisations)
      .set({ defaultCurrency: "CHF" })
      .where(eq(organisations.id, ORG));

    const { proposalId } = await run({}, { baseCurrency: "CHF" });

    expect((await stored(proposalId)).input).toMatchObject({
      currencyCode: "CHF",
    });
    expect((await diffOf(proposalId)).currency.after).toBe("CHF");
  });

  it("approving creates one draft, with an audit row", async () => {
    const { proposalId } = await run();

    expect(await approve(proposalId)).toMatchObject({ status: "done" });

    expect(await invoices()).toEqual([
      expect.objectContaining({
        kind: "invoice",
        status: "draft",
        number: null,
        contactId: client,
        payableTotal: "124.00",
      }),
    ]);
    const audit = await db.select().from(auditEvents);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorKind: "agent",
      approvalId: proposalId,
      userId: USER,
    });
  });

  it("saves what the person edited on the card", async () => {
    const { proposalId } = await run();
    const row = await stored(proposalId);
    const input = row.input as { lines: object[] };

    const { editProposal } = createProposals(registry);
    expect(
      await editProposal(person(), {
        id: proposalId,
        revision: row.revision,
        input: { ...input, lines: [{ ...input.lines[0], quantity: "3" }] },
      }),
    ).toMatchObject({ status: "edited" });
    expect(await invoices()).toEqual([]);
    expect(await approve(proposalId)).toMatchObject({ status: "done" });

    expect((await invoices())[0].payableTotal).toBe("186.00");
  });

  it("saves nothing when the person rejects", async () => {
    const { proposalId } = await run();

    await createExecutor(registry)(
      "reject_proposal",
      { id: proposalId },
      person(),
    );

    expect(await approve(proposalId)).toMatchObject({
      status: "closed",
      state: "rejected",
    });
    expect(await invoices()).toEqual([]);
  });

  it("makes one draft when approved twice", async () => {
    const { proposalId } = await run();

    await approve(proposalId);

    expect(await approve(proposalId)).toMatchObject({ status: "closed" });
    expect(await invoices()).toHaveLength(1);
  });

  it("refuses an expired proposal", async () => {
    const { proposalId } = await run();
    await db
      .update(proposals)
      .set({ expiresAt: new Date("2000-01-01T00:00:00Z") })
      .where(eq(proposals.id, proposalId));

    expect(await approve(proposalId)).toMatchObject({
      status: "closed",
      state: "expired",
    });
    expect(await invoices()).toEqual([]);
  });
});

describe("who may propose and approve a draft invoice", () => {
  it("offers no tool to a role that cannot write", () => {
    const tools = createTools(ctx({ role: "accountant" }), {
      role: "accountant",
    });

    expect(tools).not.toHaveProperty("createDraftInvoice");
  });

  it("refuses a proposal and an approval from such a role", async () => {
    const { proposalId } = await run();

    expect(
      await propose(ctx({ role: "accountant" }), "create_invoice", {}),
    ).toMatchObject({ status: "failed" });
    expect(
      await approve(proposalId, person({ role: "accountant" })),
    ).toMatchObject({ status: "failed", error: { code: "forbidden" } });
    expect(await invoices()).toEqual([]);
  });

  it("does not show another organisation the proposal", async () => {
    await db
      .insert(organisations)
      .values(testOrg({ id: OTHER_ORG, name: "Other", slug: "other" }));
    const { proposalId } = await run();

    expect(
      await approve(proposalId, person({ orgId: OTHER_ORG })),
    ).toMatchObject({ status: "not_found" });
    expect(await invoices()).toEqual([]);
  });
});

describe("what cannot be proposed", () => {
  it("tells the model when the client does not exist", async () => {
    const result = await run({ contactId: randomUUID() });

    expect(result.error?.message).toBe(
      "Refused: there is no contact with this contactId. Find it with search(contact).",
    );
    expect(await all()).toEqual([]);
  });

  it("refuses the client of another organisation", async () => {
    await db
      .insert(organisations)
      .values(testOrg({ id: OTHER_ORG, name: "Other", slug: "other" }));

    const result = await run({
      contactId: await contactIn(OTHER_ORG, "Theirs"),
    });

    expect(result.error).toBeDefined();
    expect(await all()).toEqual([]);
  });

  it("never picks a client by name, so two of one name are not guessed", async () => {
    await contactIn(ORG, "Acme");

    await expect(run({ contactId: "Acme" })).rejects.toThrow();

    expect(await all()).toEqual([]);
  });

  // The books' rule: a period locks what is issued, a draft is not yet a record.
  it("saves a draft dated in a closed period, which cannot be issued there", async () => {
    const { proposalId } = await run();
    await closePeriod();

    expect(await approve(proposalId)).toMatchObject({ status: "done" });
    const [draft] = await invoices();
    expect(draft.status).toBe("draft");

    expect(
      await createExecutor(registry)(
        "issue_invoice",
        { id: draft.id },
        person(),
      ),
    ).toMatchObject({ ok: false, error: { code: "invalid_state" } });
  });
});

/** The card's actions, as the screen calls them. */
async function editFields(id: string, change: Record<string, string>) {
  const { getProposalCard, editProposalFields } =
    await import("@/app/(app)/proposals/actions");
  const loaded = await getProposalCard(id);
  if (!loaded.ok) throw new Error("no card");
  return editProposalFields(id, loaded.card.revision, {
    ...loaded.card.fields!,
    ...change,
  });
}

async function approveOnCard(id: string) {
  const { approveProposal } = await import("@/app/(app)/proposals/actions");
  return approveProposal(id, (await stored(id)).revision);
}

describe("editing the card of a draft invoice", () => {
  const categories = async () =>
    (await db.select().from(documentLineTaxes)).map((t) => t.categoryCode);

  it.each([
    [24, "0", "Z"],
    [0, "24", "S"],
  ])(
    "changes a VAT rate of %s to %s, and the category follows",
    async (from, to, category) => {
      const { proposalId } = await run({
        items: [{ ...ITEMS[0], taxRate: from }],
      });

      expect(
        await editFields(proposalId, { "lines.0.taxes.0.rate": to }),
      ).toEqual({ ok: true, result: "saved" });
      expect(await approve(proposalId)).toMatchObject({ status: "done" });

      expect(await categories()).toEqual([category]);
    },
  );

  it("changes the due date the client's terms gave", async () => {
    const { proposalId } = await run();

    expect(await editFields(proposalId, { dueDate: "2026-12-20" })).toEqual({
      ok: true,
      result: "saved",
    });
    await approve(proposalId);

    expect((await invoices())[0].dueDate).toBe("2026-12-20");
  });

  it("says why a due date before the issue date is refused", async () => {
    const { proposalId } = await run();

    expect(await editFields(proposalId, { dueDate: "2026-11-01" })).toEqual({
      ok: false,
      error: { code: "invalid_input", refusal: { key: "dueBeforeIssue" } },
    });
  });

  it("names the client that is gone by the time of the approval", async () => {
    const { proposalId } = await run();
    await db.delete(contacts).where(eq(contacts.id, client));

    expect(await approveOnCard(proposalId)).toEqual({
      ok: false,
      error: {
        code: "invalid_input",
        field: "contactId",
        refusal: { key: "referenceGone" },
      },
    });
    expect(await invoices()).toEqual([]);
  });
});
