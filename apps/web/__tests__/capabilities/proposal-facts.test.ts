/**
 * What the person sees is what runs: on the real registry, every input field
 * of a write that has `facts` must change the diff. A field left out says why.
 * A `facts` that returns nothing or hides a field turns a row here red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  contacts,
  documentSeries,
  expenseCategories,
  files,
  products,
  proposals,
} from "@opentab/db/schema";
import {
  createExecutor,
  createProposals,
  outcomeOf,
  viewOf,
} from "@/lib/capabilities";
import {
  MAX_PROPOSAL_BYTES,
  isTooLarge,
  proposalBytes,
  tooLargeDiff,
} from "@/lib/capabilities/proposals/store";
import { registry } from "@/lib/capabilities/registry";
import { contactTaxFieldsOf, saveTaxFields } from "@/lib/contacts";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const CONTACT = "99999999-9999-4999-8999-999999999999";
const PRODUCT = "99999999-9999-4999-8999-999999999998";

/** One changed value per input field (drafted by the local model, reviewed). */
const SAMPLES: Record<string, Record<string, unknown>> = {
  create_contact: {
    type: "supplier",
    classification: "individual",
    company: "Acme Studio",
    firstName: "Ann",
    lastName: "Lee",
    email: "ann.lee@example.test",
    phone: "+30 210 555 0142",
    vatNumber: "EL999999993",
    countryCode: "GR",
    taxOffice: "DOY Athens North",
    addressLine1: "14 Ermou Street",
    addressLine2: "Suite 3",
    city: "Athens",
    postalCode: "105 56",
    region: "Attica",
    defaultCurrency: "USD",
    defaultLanguage: "el",
    defaultPaymentTerms: 30,
    notes: "Prefers email over phone.",
    arGemi: "0901234567",
  },
  update_contact: {
    type: "supplier",
    classification: "individual",
    company: "Acme Studio",
    firstName: "Ann",
    lastName: "Lee",
    email: "ann.lee@example.test",
    phone: "+30 210 555 0142",
    vatNumber: "EL999999993",
    countryCode: "GR",
    taxOffice: "DOY Athens North",
    addressLine1: "14 Ermou Street",
    addressLine2: "Suite 3",
    city: "Athens",
    postalCode: "105 56",
    region: "Attica",
    defaultCurrency: "USD",
    defaultLanguage: "el",
    defaultPaymentTerms: 30,
    notes: "Prefers email over phone.",
    arGemi: "0901234567",
  },
  create_product: {
    name: "Consulting hour",
    description: "Hourly advisory work",
    unitPrice: 12.5,
    unit: "hour",
    taxCategory: "reduced",
    vatRate: 13,
    active: false,
  },
  update_product: {
    name: "Consulting hour",
    description: "Hourly advisory work",
    unitPrice: 12.5,
    unit: "hour",
    taxCategory: "reduced",
    vatRate: 13,
    active: false,
  },
};

const FILE = "99999999-9999-4999-8999-999999999997";
const CATEGORY = "99999999-9999-4999-8999-999999999996";

SAMPLES.create_bill = {
  contactId: CONTACT,
  counterpartyName: "Acme Studio",
  counterpartyTaxId: "999999993",
  counterpartyCountry: "DE",
  number: "A-7",
  issueDate: "2026-02-02",
  dueDate: "2026-03-01",
  categoryId: CATEGORY,
  currencyCode: "GBP",
  exchangeRate: "0.9",
  pricesIncludeTax: true,
  notes: "Paper",
  terms: "On delivery",
  internalNotes: "For the archive",
  paidOn: "2026-02-03",
  amountsMode: "recorded",
  lines: [{ name: "Ink", quantity: "1", unitPrice: "20", taxes: [] }],
  fileId: FILE,
};

const OTHER_CONTACT = "99999999-9999-4999-8999-999999999995";
const SERIES = "99999999-9999-4999-8999-999999999994";

SAMPLES.create_invoice = {
  contactId: OTHER_CONTACT,
  seriesId: SERIES,
  issueDate: "2026-02-02",
  dueDate: "2026-03-01",
  currencyCode: "GBP",
  exchangeRate: "0.9",
  pricesIncludeTax: true,
  notes: "Thank you",
  terms: "On delivery",
  internalNotes: "For the archive",
  lines: [{ name: "Ink", quantity: "1", unitPrice: "20", taxes: [] }],
};

/** Where the card shows a field under another name than the input's. */
const SHOWN_AS: Record<string, string> = {
  contactId: "contact",
  counterpartyTaxId: "taxId",
  counterpartyCountry: "country",
  categoryId: "category",
  seriesId: "series",
  currencyCode: "currency",
  lines: "lines.0.name",
  fileId: "file",
};

/** Fields that are not a change, each with its reason. */
const OMITTED: Record<string, Record<string, string>> = {
  update_contact: { id: "selects the record, it is not a change" },
  update_product: { id: "selects the record, it is not a change" },
  create_contact: {},
  create_product: {},
  create_bill: {
    attemptId: "stops a second save of one form; it changes no record",
  },
  create_invoice: {
    attemptId: "stops a second save of one form; it changes no record",
  },
};

/** A create needs these to be valid; each sample replaces one of them or adds a field. */
const BASE: Record<string, Record<string, unknown>> = {
  create_contact: {
    type: "client",
    classification: "business",
    company: "Base Ltd",
  },
  create_product: {
    name: "Base",
    unitPrice: 10,
    unit: "item",
    taxCategory: "standard",
  },
  update_contact: { id: CONTACT },
  update_product: { id: PRODUCT },
  create_invoice: {
    contactId: CONTACT,
    issueDate: "2026-01-01",
    currencyCode: "USD",
    exchangeRate: "0.8",
    lines: [{ name: "Base", quantity: "1", unitPrice: "10", taxes: [] }],
  },
  create_bill: {
    counterpartyName: "Base Ltd",
    issueDate: "2026-01-01",
    // A foreign currency with its rate: nothing is looked up.
    currencyCode: "USD",
    exchangeRate: "0.8",
    lines: [
      {
        name: "Base",
        quantity: "1",
        unitPrice: "10",
        netAmount: "10",
        taxes: [],
      },
    ],
  },
};

const proposable = registry.capabilities.filter(
  (c) =>
    c.effect === "write" &&
    c.facts &&
    c.surfaces.some((s) => s === "agent" || s === "mcp"),
);

let db: Db;
let teardown: () => Promise<void>;
const web = () => ctxFor(db);
const agent = () =>
  ctxFor(db, { channel: "agent", actor: { kind: "agent", threadId: null } });

beforeEach(async () => {
  // An MCP row only runs while connected apps are on.
  vi.stubEnv("FEATURE_MCP", "on");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://opentab.example.test");
  ({ db, teardown } = await setupDb());
  await db.insert(contacts).values({
    id: CONTACT,
    orgId: ORG,
    displayName: "Old Co",
    company: "Old Co",
    type: "client",
    classification: "business",
  });
  await db.insert(contacts).values({
    id: OTHER_CONTACT,
    orgId: ORG,
    displayName: "Other Co",
    company: "Other Co",
    type: "client",
    classification: "business",
  });
  await db.insert(documentSeries).values({
    id: SERIES,
    orgId: ORG,
    kind: "invoice",
    prefix: "EXP",
  });
  await db.insert(products).values({
    id: PRODUCT,
    orgId: ORG,
    name: "Old",
    unitPrice: "10.00",
    unit: "item",
    taxCategory: "standard",
    active: true,
  });
  await db.insert(expenseCategories).values({
    id: CATEGORY,
    orgId: ORG,
    groupCode: "other",
    code: "other",
    name: "Other",
  });
  await db.insert(files).values({
    storedAt: new Date(),
    id: FILE,
    orgId: ORG,
    storageKey: "k/receipt.pdf",
    sha256: "a".repeat(64),
    mimeType: "application/pdf",
    size: 1,
    originalName: "receipt.pdf",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  return teardown();
});

async function diffOf(name: string, input: Record<string, unknown>) {
  const out = await createProposals(registry).propose(agent(), name, input);
  if (out.status !== "pending") {
    throw new Error(`${name} not proposable: ${JSON.stringify(out)}`);
  }
  return out.diff;
}

describe("facts show every input field", () => {
  it("the real registry has writes with facts to check", () => {
    expect(proposable.map((c) => c.name).sort()).toEqual(
      Object.keys(SAMPLES).sort(),
    );
  });

  it.each(proposable.map((c) => [c.name, c] as const))(
    "%s: every input field is a sample or named as left out",
    (name, cap) => {
      const schema = z.toJSONSchema(cap.input, { io: "input" }) as {
        properties: Record<string, unknown>;
      };
      expect(Object.keys(schema.properties).sort()).toEqual(
        [...Object.keys(SAMPLES[name]), ...Object.keys(OMITTED[name])].sort(),
      );
      for (const reason of Object.values(OMITTED[name])) {
        expect(reason.length).toBeGreaterThan(10);
      }
    },
  );

  const rows = Object.entries(SAMPLES).flatMap(([name, fields]) =>
    Object.entries(fields).map(
      ([field, value]) => [name, field, value] as const,
    ),
  );

  it.each(rows)(
    "%s: changing %s changes the diff",
    async (name, field, value) => {
      const base = await diffOf(name, BASE[name]).catch(() => ({}));
      const changed = await diffOf(name, { ...BASE[name], [field]: value });
      const document = name === "create_bill" || name === "create_invoice";
      const key = (document && SHOWN_AS[field]) || field;
      expect(changed[key], `${field} missing from the diff`).toBeDefined();
      expect(changed[key]).not.toEqual((base as typeof changed)[key]);
    },
  );

  it("an empty diff is refused in the in-app chat", async () => {
    const out = await createProposals(registry).propose(
      agent(),
      "update_contact",
      { id: CONTACT, company: "Old Co" },
    );
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
  });

  it("on MCP an empty diff is stored like any other and the answer shows no diff", async () => {
    const mcp = ctxFor(db, { channel: "mcp" });
    const same = await createProposals(registry).propose(
      mcp,
      "update_contact",
      {
        id: CONTACT,
        company: "Old Co",
      },
    );
    const other = await createProposals(registry).propose(
      mcp,
      "update_contact",
      {
        id: CONTACT,
        company: "Other Co",
      },
    );
    for (const out of [same, other]) {
      expect(out.status).toBe("pending");
      expect((out as { diff: unknown }).diff).toEqual({});
    }
    expect(Object.keys(same).sort()).toEqual(Object.keys(other).sort());
    expect(await db.select().from(proposals)).toHaveLength(2);
  });

  it("on MCP the size refusal never depends on stored values: equal and different guesses get the same answer", async () => {
    const stored = "s".repeat(20_000);
    await db
      .update(contacts)
      .set({ notes: stored })
      .where(eq(contacts.id, CONTACT));
    const mcp = ctxFor(db, { channel: "mcp" });
    const answer = (notes: string) =>
      createProposals(registry).propose(mcp, "update_contact", {
        id: CONTACT,
        notes,
      });
    const equal = await answer(stored);
    const different = await answer("d".repeat(20_000));
    expect(equal).toEqual(different);
    expect(equal).toMatchObject({
      status: "failed",
      error: { code: "unavailable" },
    });
    expect(JSON.stringify(equal)).not.toMatch(/size|large|stored|notes/i);
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it("on MCP an ordinary stored value fits beside the input", async () => {
    await db
      .update(contacts)
      .set({ notes: "s".repeat(4_000) })
      .where(eq(contacts.id, CONTACT));
    const out = await createProposals(registry).propose(
      ctxFor(db, { channel: "mcp" }),
      "update_contact",
      { id: CONTACT, notes: "d".repeat(4_000) },
    );
    expect(out.status).toBe("pending");
  });

  it("on MCP a diff too large for the table is stored with a marker; guesses at the exact boundary look the same", async () => {
    const stored = "AB1234567";
    const mcp = ctxFor(db, { channel: "mcp" });
    const inputOf = (vatNumber: string) => ({
      id: CONTACT,
      vatNumber,
      notes: "f".repeat(6_000),
    });
    const total = async (vatNumber: string) => {
      let diff = {};
      await createExecutor(registry)(
        "update_contact",
        inputOf(vatNumber),
        mcp,
        {
          dryRun: true,
          onDiff: (d) => (diff = d),
        },
      );
      return proposalBytes({ input: inputOf(vatNumber), diff })!;
    };
    await saveTaxFields(db, ORG, CONTACT, { vatNumber: stored });
    const setStored = (notes: string) =>
      db.update(contacts).set({ notes }).where(eq(contacts.id, CONTACT));
    // The stored notes appear once in the diff, so one byte of filler is one byte of total.
    await setStored("s".repeat(1_000));
    const filler = 1_000 + MAX_PROPOSAL_BYTES - (await total(stored));
    await setStored("s".repeat(filler));
    expect(await total(stored)).toBe(MAX_PROPOSAL_BYTES);
    expect(await total("ZZ9999999")).toBeGreaterThan(MAX_PROPOSAL_BYTES);

    const p = createProposals(registry);
    const equal = await p.propose(mcp, "update_contact", inputOf(stored));
    const different = await p.propose(
      mcp,
      "update_contact",
      inputOf("ZZ9999999"),
    );
    expect(equal.status).toBe("pending");
    expect({ ...equal, id: 0 }).toEqual({ ...different, id: 0 });
    expect((equal as { diff: unknown }).diff).toEqual({});

    const rows = await db.select().from(proposals);
    const [kept, marked] = [equal, different].map((o) =>
      rows.find((r) => r.id === (o as { id: string }).id)!,
    );
    expect(isTooLarge(kept.diff)).toBe(false);
    expect(marked.diff).toEqual(tooLargeDiff());
    // The client reads the same status for both.
    expect(outcomeOf(viewOf({ ...kept, expired: false }))).toEqual(
      outcomeOf(viewOf({ ...marked, expired: false })),
    );

    // Never runs what was not shown; rejecting still works.
    expect(await p.runProposal(web(), { id: marked.id, revision: 1 })).toEqual({
      status: "too_large",
    });
    expect((await contactTaxFieldsOf(db, ORG, CONTACT, null)).vatNumber).toBe(
      stored,
    );
    expect(
      (
        await createExecutor(registry)(
          "reject_proposal",
          { id: marked.id },
          web(),
        )
      ).ok,
    ).toBe(true);
  });

  it.each(proposable.map((c) => [c.name, c] as const))(
    "%s: facts takes the row lock, so the diff is of the row that is written",
    async (_name, cap) => {
      const modes: string[] = [];
      const done = Promise.resolve([]);
      // Every query finds nothing; only the locks it asks for are kept.
      const query: Record<string, unknown> = {
        then: done.then.bind(done),
        for: (mode: string) => {
          modes.push(mode);
          return done;
        },
      };
      for (const step of ["from", "where", "innerJoin", "orderBy"]) {
        query[step] = () => query;
      }
      const fake = { select: () => query, execute: () => done };
      const ctx = { ...agent(), db: fake } as never;
      await cap.facts!(ctx, { id: CONTACT } as never, { id: CONTACT } as never);
      // A contact stays open to the records that name it (a key share lock).
      const mode = cap.entity === "contact" ? "no key update" : "update";
      expect(new Set(modes)).toEqual(new Set([mode]));
    },
  );
});
