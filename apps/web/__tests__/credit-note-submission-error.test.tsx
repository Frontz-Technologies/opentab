// @vitest-environment jsdom
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  creditNotes,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
} from "@opentab/db/schema";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("../messages/en.json");
  return {
    getTranslations: async (namespace: "invoices") =>
      createTranslator({ locale: "en", messages, namespace }),
  };
});

import { SubmissionError } from "../app/(app)/credit-notes/[id]/submission-error";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
let ctx: TestDb;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ctx = await createTestDb();
  const orgs = await ctx.db
    .insert(organisations)
    .values([
      { name: "A", slug: "cn-error-a", countryCode: "GR" },
      { name: "B", slug: "cn-error-b", countryCode: "GR" },
    ])
    .returning();
  [orgA, orgB] = orgs.map((o) => o.id);
});
afterAll(() => ctx.teardown());
beforeEach(() => {
  vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

type Attempt = {
  status: number;
  errorMessage?: string;
  errorCode?: string;
  attemptCount?: number;
};

async function show(
  attempts: Attempt[],
  viewer = orgA,
  status: number = CREDIT_NOTE_STATUS.SENT,
) {
  const [contact] = await ctx.db
    .insert(contacts)
    .values({ orgId: orgA, displayName: "Client" })
    .returning();
  const [cn] = await ctx.db
    .insert(creditNotes)
    .values({
      orgId: orgA,
      contactId: contact.id,
      issueDate: "2026-04-25",
      contactName: "Client",
      reason: CREDIT_NOTE_REASON.RETURN,
      status,
    })
    .returning();
  for (const [i, attempt] of attempts.entries()) {
    await ctx.db.insert(countryIntegrationSubmissions).values({
      orgId: orgA,
      countryCode: "GR",
      kind: "mydata",
      creditNoteId: cn.id,
      createdAt: new Date(Date.UTC(2026, 3, 25, i)),
      ...attempt,
    });
  }
  const node = await SubmissionError({
    db: ctx.db,
    orgId: viewer,
    creditNoteId: cn.id,
  });
  render(<>{node}</>);
}

it("shows why the tax authority refused the credit note", async () => {
  await show([{ status: STATUS.FAILED, errorMessage: "207: sums differ" }]);
  expect(screen.getByRole("alert").textContent).toContain("207: sums differ");
});

it("translates a stored code", async () => {
  await show([
    { status: STATUS.FAILED, errorMessage: "vat:rate_not_supported" },
  ]);
  expect(screen.getByRole("alert").textContent).toContain(
    en.invoices.vatRateNotSupported,
  );
});

it("shows nothing once a send is confirmed, before a send, or to another org", async () => {
  await show([
    { status: STATUS.CONFIRMED },
    { status: STATUS.FAILED, errorMessage: "late" },
  ]);
  await show([]);
  await show([{ status: STATUS.FAILED, errorMessage: "secret" }], orgB);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows nothing once the credit note is cancelled", async () => {
  await show(
    [{ status: STATUS.FAILED, errorMessage: "vat:rate_not_supported" }],
    orgA,
    CREDIT_NOTE_STATUS.CANCELLED,
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("warns on a cancelled credit note whose send is unclear", async () => {
  const cancelled = CREDIT_NOTE_STATUS.CANCELLED;
  await show(
    [{ status: STATUS.FAILED, errorCode: "SEND_UNCLEAR", attemptCount: 1 }],
    orgA,
    cancelled,
  );
  expect(screen.getByRole("alert").textContent).toBe(
    en.invoices.cancelledMaybeSent,
  );
  cleanup();
  await show([{ status: STATUS.PENDING }], orgA, cancelled);
  expect(screen.getByRole("alert").textContent).toBe(
    en.invoices.cancelledMaybeSent,
  );
});

it("shows no refusal while direct submission is off", async () => {
  vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
  await show([{ status: STATUS.FAILED, errorMessage: "x" }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("still warns on a cancelled credit note with an unclear send while direct submission is off", async () => {
  vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
  await show(
    [{ status: STATUS.FAILED, errorCode: "SEND_UNCLEAR", attemptCount: 1 }],
    orgA,
    CREDIT_NOTE_STATUS.CANCELLED,
  );
  expect(screen.getByRole("alert").textContent).toBe(
    en.invoices.cancelledMaybeSent,
  );
});

it("has every new text in en, el and es", () => {
  for (const pick of [
    (m: typeof en) => m.invoices.vatRateNotSupported,
    (m: typeof en) => m.invoices.lineTotalsMismatch,
    (m: typeof en) => m.invoices.cancelledMaybeSent,
    (m: typeof en) => m.invoices.sendNotAllowed,
    (m: typeof en) => m.invoices.noTaxId,
    (m: typeof en) => m.invoices.missingParentMark,
    (m: typeof en) => m.invoices.credentialsUnreadable,
    (m: typeof en) => m.creditNotes.submissionFailed,
  ]) {
    const texts = [en, el as typeof en, es as typeof en].map(pick);
    expect(texts.every(Boolean)).toBe(true);
    expect(new Set(texts).size).toBe(3);
  }
});

it("tells the user to cancel the document and create a new one", () => {
  // The refusal comes when the document is already sent, so it cannot be edited.
  for (const key of [
    "vatExemptionRequired",
    "vatRateNotSupported",
    "lineTotalsMismatch",
    "noTaxId",
    "missingParentMark",
    "credentialsUnreadable",
  ] as const) {
    expect(en.invoices[key], key).toMatch(/cancel .* create a new one/);
  }
  expect(en.invoices.vatRateNotSupported).not.toMatch(/check the vat rate/i);
});
