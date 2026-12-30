import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationSubmissions,
  creditNotes,
  invoiceSequences,
  organisations,
  CREDIT_NOTE_STATUS,
} from "@opentab/db/schema";

// Guards that origin = "external" credit notes stay read-only: nothing may
// number, publish, send, cancel, delete, edit, submit or print them.

const { dbHolder, getSessionMock, providerMock, submitMock } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    providerMock: vi.fn(),
    submitMock: vi.fn(),
  }),
);

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
// If a guard is missing the code reaches the country provider: fail loudly.
vi.mock("@/lib/country", async (orig) => ({
  ...(await orig<typeof import("@/lib/country")>()),
  getCountryProvider: providerMock,
}));
vi.mock("@/lib/country/submit-credit-note", async (orig) => ({
  ...(await orig<typeof import("@/lib/country/submit-credit-note")>()),
  submitCreditNoteThroughPlugins: submitMock,
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: vi.fn(async () => Buffer.from("pdf")),
}));

const creditNoteActions = await import("@/app/(app)/credit-notes/actions");
const { assignDocumentNumber, renderCreditNotePdf } =
  await import("@/lib/invoicing");
const realSubmit = await vi.importActual<
  typeof import("@/lib/country/submit-credit-note")
>("@/lib/country/submit-credit-note");

let teardown: () => Promise<void>;
let orgId: string;
let seq = 0;

const db = () => dbHolder.current;

function session(org: string) {
  return {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role: "owner",
    org: {
      id: org,
      name: "Org",
      slug: "org",
      countryCode: "GR",
      defaultCurrency: "EUR",
      fiscalYearStart: 1,
      taxId: null,
      taxAuthority: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      region: null,
      phone: null,
      setupCompletedSteps: [],
      isDemo: false,
    },
  };
}

async function seedCreditNote(
  status: number,
  values: Partial<typeof creditNotes.$inferInsert> = {},
) {
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  const [row] = await db()
    .insert(creditNotes)
    .values({
      orgId,
      contactId: contact.id,
      status,
      issueDate: "2026-03-10",
      contactName: "Client",
      reason: "correction",
      total: "124.00",
      ...values,
    })
    .returning();
  return row;
}

const external = (status: number, creditNoteNumber: string | null = null) =>
  seedCreditNote(status, { origin: "external", creditNoteNumber });

const reload = async (id: string) =>
  (await db().select().from(creditNotes).where(eq(creditNotes.id, id)))[0];
const sequences = () =>
  db().select().from(invoiceSequences).where(eq(invoiceSequences.orgId, orgId));
const submissions = () =>
  db()
    .select()
    .from(countryIntegrationSubmissions)
    .where(eq(countryIntegrationSubmissions.orgId, orgId));

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  // A fresh organisation per test: numbers and sequences start empty.
  const [org] = await db()
    .insert(organisations)
    .values({ name: "T", slug: `cn-ext-guard-${++seq}`, countryCode: "GR" })
    .returning();
  orgId = org.id;
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
  providerMock.mockReset();
  providerMock.mockImplementation(() => {
    throw new Error("country provider reached");
  });
  submitMock.mockReset();
});

describe("credit note actions refuse an external credit note", () => {
  it("lists every exported action, so a new one is decided here", () => {
    expect(Object.keys(creditNoteActions).sort()).toEqual([
      "cancelCreditNote",
      "createCreditNote",
      "deleteCreditNote",
      "publishCreditNote",
      "sendCreditNote",
      "updateCreditNote",
    ]);
  });

  it.each([
    ["publishCreditNote", CREDIT_NOTE_STATUS.DRAFT],
    ["sendCreditNote", CREDIT_NOTE_STATUS.DRAFT],
    ["sendCreditNote", CREDIT_NOTE_STATUS.PUBLISHED],
    ["cancelCreditNote", CREDIT_NOTE_STATUS.SENT],
    ["deleteCreditNote", CREDIT_NOTE_STATUS.DRAFT],
  ] as const)(
    "%s on an external credit note in status %i changes nothing",
    async (name, status) => {
      const note = await external(status);
      const result = (await creditNoteActions[name](note.id)) as {
        success: boolean;
        error: string;
      };
      expect(result).toEqual({ success: false, error: "external_credit_note" });
      expect(await reload(note.id)).toMatchObject({
        status,
        creditNoteNumber: null,
        sentAt: null,
        origin: "external",
      });
      expect(await sequences()).toHaveLength(0);
      expect(await submissions()).toHaveLength(0);
      // Nothing is sent to the tax authority.
      expect(submitMock).not.toHaveBeenCalled();
      expect(providerMock).not.toHaveBeenCalled();
    },
  );

  it("updateCreditNote on an external draft changes nothing", async () => {
    const note = await external(CREDIT_NOTE_STATUS.DRAFT);
    const form = new FormData();
    form.set("contactName", "Changed");
    const result = await creditNoteActions.updateCreditNote(note.id, form);
    expect(result).toEqual({
      success: false,
      error: { _: ["external_credit_note"] },
    });
    expect((await reload(note.id)).contactName).toBe("Client");
  });

  it("another organisation's credit note is not found", async () => {
    const [other] = await db()
      .insert(organisations)
      .values({ name: "O", slug: `cn-ext-other-${++seq}`, countryCode: "GR" })
      .returning();
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId: other.id, displayName: "C" })
      .returning();
    const [theirs] = await db()
      .insert(creditNotes)
      .values({
        orgId: other.id,
        contactId: contact.id,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-03-10",
        contactName: "C",
        reason: "correction",
        origin: "external",
      })
      .returning();
    expect(await creditNoteActions.cancelCreditNote(theirs.id)).toEqual({
      success: false,
      error: "Credit note not found",
    });
  });

  it("a credit note issued here can still be sent (and submitted), cancelled and deleted", async () => {
    const toSend = await seedCreditNote(CREDIT_NOTE_STATUS.PUBLISHED, {
      creditNoteNumber: "CN-1",
    });
    expect(await creditNoteActions.sendCreditNote(toSend.id)).toEqual({
      success: true,
    });
    expect(submitMock).toHaveBeenCalledTimes(1);
    const sent = await seedCreditNote(CREDIT_NOTE_STATUS.SENT, {
      creditNoteNumber: "CN-2",
    });
    expect(await creditNoteActions.cancelCreditNote(sent.id)).toEqual({
      success: true,
    });
    const draft = await seedCreditNote(CREDIT_NOTE_STATUS.DRAFT);
    expect(await creditNoteActions.deleteCreditNote(draft.id)).toEqual({
      success: true,
    });
  });

  it("a credit note issued here can still be published and numbered", async () => {
    const mine = await seedCreditNote(CREDIT_NOTE_STATUS.DRAFT);
    const result = await creditNoteActions.publishCreditNote(mine.id);
    expect(result).toEqual({ success: true });
    const after = await reload(mine.id);
    expect(after.status).toBe(CREDIT_NOTE_STATUS.PUBLISHED);
    expect(after.creditNoteNumber).toMatch(/\d/);
  });
});

describe("numbering, PDF and submission", () => {
  it("never gives an external credit note a number", async () => {
    const note = await external(CREDIT_NOTE_STATUS.SENT);
    await expect(
      assignDocumentNumber("credit_note", note.id, orgId, dbHolder.current),
    ).rejects.toThrow("external_credit_note");
    expect((await reload(note.id)).creditNoteNumber).toBeNull();
    expect(await sequences()).toHaveLength(0);
  });

  it("renders a PDF for a credit note issued here", async () => {
    const note = await seedCreditNote(CREDIT_NOTE_STATUS.SENT, {
      creditNoteNumber: "CN-3",
    });
    expect(await renderCreditNotePdf(orgId, note.id)).not.toBeNull();
  });

  it("the submit goes past the guard for a credit note issued here", async () => {
    providerMock.mockReturnValue({ code: "GR", integrations: [{}] });
    const note = await seedCreditNote(CREDIT_NOTE_STATUS.SENT, {
      creditNoteNumber: "CN-4",
    });
    const results = await realSubmit
      .submitCreditNoteThroughPlugins(
        note.id,
        { id: orgId, taxId: null, countryCode: "GR" },
        "u1",
      )
      .catch(() => null);
    expect(results?.[0]?.errorCode).not.toBe("EXTERNAL_CREDIT_NOTE");
  });

  it("renders no PDF for an external credit note", async () => {
    const note = await external(CREDIT_NOTE_STATUS.SENT, "A 1");
    expect(await renderCreditNotePdf(orgId, note.id)).toBeNull();
  });

  it("submitCreditNoteThroughPlugins refuses an external credit note before any integration runs", async () => {
    providerMock.mockReturnValue({ code: "GR", integrations: [{}] });
    const note = await external(CREDIT_NOTE_STATUS.SENT, "A 2");
    const results = await realSubmit.submitCreditNoteThroughPlugins(
      note.id,
      { id: orgId, taxId: null, countryCode: "GR" },
      "u1",
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      ok: false,
      errorCode: "EXTERNAL_CREDIT_NOTE",
    });
    expect(await submissions()).toHaveLength(0);
  });
});
