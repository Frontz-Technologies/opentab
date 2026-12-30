import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { UnrecoverableError } from "bullmq";
import { AiBudgetExceededError, AiConfigError } from "@/lib/ai-usage";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  mailboxAccounts,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, files, storage, ai } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
  /** Runs while a file is being read, to act during a slow storage read. */
  storage: { during: null as null | (() => Promise<void>) },
  ai: {
    feature: true,
    settings: null as null | {
      enabled: boolean;
      receiptExtractionEnabled: boolean;
    },
    secret: { apiKey: "k", model: "m" } as
      | null
      | "undecryptable"
      | {
          apiKey: string;
          model: string;
        },
    extract: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => {
    await storage.during?.();
    return files.get(key);
  }),
}));
vi.mock("@/lib/expenses/ai-extraction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/expenses/ai-extraction")>()),
  extractReceiptData: (...args: unknown[]) => ai.extract(...args),
}));
vi.mock("@/lib/ai", () => ({
  isFeatureEnabled: () => ai.feature,
  getAiSettings: async () => ai.settings,
  getAiSettingsSecret: async () => {
    if (ai.secret === "undecryptable") throw new Error("bad decrypt");
    return ai.secret;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { getFxRateWithFallback } from "@/lib/fx";
import { ExtractionDeclined } from "@/lib/expenses/ai-extraction";
import { processSourceRecord } from "@/lib/jobs/processors/process-source-record";
import {
  createExpenseFromSourceRecord,
  getStagedSource,
  ignoreStagedSource,
  importNotInvoice,
  savedPaidProof,
  savedPaymentQuote,
  savedTotal,
  stageSourceFile,
  setReadState,
} from "@/lib/documents";

let n = 0;
const reading = (over: Record<string, unknown> = {}) => ({
  vendorName: "Supplier SA",
  vendorVat: "EL123456789",
  date: "2026-03-10",
  totalAmount: "124.00",
  currency: "EUR",
  description: null,
  categoryCode: null,
  documentNumber: "TPY 0012",
  documentType: "invoice",
  lineItems: [],
  ...over,
});

describe("process-source-record", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  const db = () => dbHolder.current;
  const last = { finalAttempt: false };
  const final = { finalAttempt: true };

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "read-a");
    orgB = await seedOrg(ctx.db, "read-b");
    for (const org of [orgA, orgB]) {
      await ctx.db.insert(mailboxAccounts).values({
        orgId: org,
        preset: "custom",
        host: "mail.example.test",
        port: 993,
        username: "u",
        passwordEncrypted: "x",
      });
    }
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    ai.feature = true;
    ai.settings = null;
    ai.secret = { apiKey: "k", model: "m" };
    ai.extract.mockReset();
    storage.during = null;
    await db()
      .update(mailboxAccounts)
      .set({ enabled: true })
      .where(eq(mailboxAccounts.orgId, orgA));
  });

  async function stage(org = orgA) {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 file ${n}`);
    const out = await stageSourceFile(org, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `ref-${n}`,
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    return out.inboundDocumentId;
  }
  const run = (org: string, id: string, opts = last) =>
    processSourceRecord({ orgId: org, inboundDocumentId: id }, opts);
  const stateOf = async (id: string) =>
    (await getStagedSource(orgA, id))?.rawPayloadJson as {
      read: { state: string };
    };

  it("turns a good reading into one draft expense with the Email source", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading());
    expect(await run(orgA, id)).toEqual({ status: "done" });
    const row = await getStagedSource(orgA, id);
    expect(row?.matchedExpenseId).toBeTruthy();
    const [expense] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, row!.matchedExpenseId!));
    expect(expense).toMatchObject({ source: "mailbox", total: "124.00" });
    // A second run changes nothing and makes no second call.
    expect(await run(orgA, id)).toEqual({ status: "skipped" });
    expect(ai.extract).toHaveBeenCalledTimes(1);
  });

  it("keeps the approved proof of payment beside the amount, and only the approved one", async () => {
    const proofAfter = async (over: Record<string, unknown>) => {
      const id = await stage();
      ai.extract.mockResolvedValue(reading(over));
      expect(await run(orgA, id)).toEqual({ status: "done" });
      return savedPaidProof((await getStagedSource(orgA, id))?.rawPayloadJson);
    };
    const paid = {
      paymentStatus: "paid_in_full",
      paymentProof: "CASH 124.00",
      paymentDemand: "",
    };
    expect(await proofAfter({ ...paid, documentNumber: "P-1" })).toBe(
      "CASH 124.00",
    );
    expect(
      await proofAfter({
        ...paid,
        documentNumber: "P-2",
        paymentDemand: "Due 1 April",
      }),
    ).toBeNull();
  });

  it("keeps a half-read receipt as a receipt, with its words to show", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(
      reading({
        documentType: "receipt",
        totalAmount: null,
        documentNumber: "P-3",
        paymentStatus: "paid_in_full",
        paymentProof: "PAID",
        paymentDemand: "",
      }),
    );
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    const row = await getStagedSource(orgA, id);
    expect(row?.kind).toBe("receipt");
    expect(savedPaymentQuote(row?.rawPayloadJson)).toBe("PAID");
    expect(savedPaidProof(row?.rawPayloadJson)).toBeNull();
  });

  it("sends the file and nothing else to the model", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ documentNumber: "N-2" }));
    await run(orgA, id);
    const [buffer, mime, key, model, categories] = ai.extract.mock.calls[0];
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect([mime, key, model, categories]).toEqual([
      "application/pdf",
      "k",
      "m",
      [],
    ]);
    // The 7th argument is the last check before the file leaves; the 8th
    // says whose usage the call counts toward.
    expect(ai.extract.mock.calls[0]).toHaveLength(8);
    expect(typeof ai.extract.mock.calls[0][6]).toBe("function");
    expect(ai.extract.mock.calls[0][7]).toEqual({
      orgId: orgA,
      feature: "extraction",
    });
  });

  it("never turns an imported file back: a read that started before Import anyway ends after it", async () => {
    const id = await stage();
    let finish!: (value: unknown) => void;
    ai.extract.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const late = run(orgA, id);
    // Another read judged the file not an invoice; the user imports it,
    // twice in a row.
    await vi.waitFor(() => expect(ai.extract).toHaveBeenCalledTimes(1));
    await ignoreStagedSource(orgA, id, "not_invoice");
    expect(await importNotInvoice(orgA, id)).toBe(true);
    expect(await importNotInvoice(orgA, id)).toBe(false);
    // The first read now ends with the same verdict.
    finish(reading({ documentType: "other" }));
    await late;
    expect(await getStagedSource(orgA, id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      ignoreReason: null,
    });
    expect((await stateOf(id)).read.state).toBe("incomplete");
  });

  it("keeps a file the model calls not an invoice, ignored, with the file", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ documentType: "other" }));
    expect(await run(orgA, id)).toEqual({ status: "not_invoice" });
    expect(await getStagedSource(orgA, id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "not_invoice",
      matchedExpenseId: null,
    });
    expect((await getStagedSource(orgA, id))?.filePath).toBeTruthy();
  });

  it("makes a partial or implausible reading a to-do, not an expense", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ totalAmount: "abc" }));
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    expect((await stateOf(id)).read.state).toBe("incomplete");
    expect((await getStagedSource(orgA, id))?.matchedExpenseId).toBeNull();
    expect(await run(orgA, id)).toEqual({ status: "skipped" });
  });

  it("keeps what was usable from an incomplete reading, and Create expense starts from it", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(
      reading({ date: null, documentNumber: "UNIQ-1" }),
    );
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    const row = await getStagedSource(orgA, id);
    expect(row).toMatchObject({
      amount: null,
      counterpartyName: "Supplier SA",
      documentNumber: "UNIQ-1",
      currency: "EUR",
    });
    expect(row?.counterpartyTaxId).toBeTruthy();
    expect(savedTotal(row?.rawPayloadJson)).toBe("124");
    const created = await createExpenseFromSourceRecord(orgA, id);
    if (created.kind !== "created") throw new Error("expected created");
    const [expense] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, created.expenseId));
    expect(expense).toMatchObject({
      total: "124.00",
      contactName: "Supplier SA",
    });
  });

  it("Create expense on a half-read file: no second expense for a document the user has, no credit note, no number in a currency without a rate", async () => {
    // The same supplier, number and total already is an expense (first test).
    const dup = await stage();
    ai.extract.mockResolvedValue(reading({ date: null }));
    await run(orgA, dup);
    expect(await createExpenseFromSourceRecord(orgA, dup)).toMatchObject({
      kind: "unsupported",
    });

    const credit = await stage();
    ai.extract.mockResolvedValue(
      reading({
        date: null,
        documentNumber: "CN-1",
        documentType: "credit_note",
      }),
    );
    await run(orgA, credit);
    expect(await createExpenseFromSourceRecord(orgA, credit)).toEqual({
      kind: "unsupported",
      reason: "credit_note",
    });

    const rsd = await stage();
    ai.extract.mockResolvedValue(
      reading({
        date: null,
        documentNumber: "RSD-1",
        currency: "RSD",
        totalAmount: "58500",
      }),
    );
    await run(orgA, rsd);
    const made = await createExpenseFromSourceRecord(orgA, rsd);
    if (made.kind !== "created") throw new Error("expected created");
    const [expense] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, made.expenseId));
    expect(expense.total).toBe("0.00");
  });

  it("does not keep a total that is ambiguous", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ totalAmount: "1,234" }));
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    expect(
      savedTotal((await getStagedSource(orgA, id))?.rawPayloadJson),
    ).toBeNull();
  });

  describe("when nothing may go to the model", () => {
    it.each([
      ["the extraction flag is off", () => (ai.feature = false)],
      [
        "the organisation switched AI off",
        () =>
          (ai.settings = { enabled: false, receiptExtractionEnabled: true }),
      ],
      [
        "the organisation switched extraction off",
        () =>
          (ai.settings = { enabled: true, receiptExtractionEnabled: false }),
      ],
      ["there is no key or the endpoint is rejected", () => (ai.secret = null)],
      [
        "the stored key cannot be decrypted",
        () => (ai.secret = "undecryptable"),
      ],
    ])("keeps the file and makes no call: %s", async (_name, setup) => {
      setup();
      const id = await stage();
      expect(await run(orgA, id)).toEqual({ status: "no_ai" });
      expect(ai.extract).not.toHaveBeenCalled();
      expect((await stateOf(id)).read.state).toBe("no_ai");
    });

    it("reads a waiting file once AI is available again", async () => {
      ai.secret = null;
      const id = await stage();
      await run(orgA, id);
      ai.secret = { apiKey: "k", model: "m" };
      ai.extract.mockResolvedValue(reading({ documentNumber: "N-3" }));
      expect(await run(orgA, id)).toEqual({ status: "done" });
    });

    it("stops for a disabled or missing mailbox, and reads again when it is back", async () => {
      const id = await stage();
      await db()
        .update(mailboxAccounts)
        .set({ enabled: false })
        .where(eq(mailboxAccounts.orgId, orgA));
      expect(await run(orgA, id)).toEqual({ status: "stopped" });
      expect(ai.extract).not.toHaveBeenCalled();
      expect((await stateOf(id)).read.state).toBe("stopped");
      await db()
        .update(mailboxAccounts)
        .set({ enabled: true })
        .where(eq(mailboxAccounts.orgId, orgA));
      ai.extract.mockResolvedValue(reading({ documentNumber: "N-4" }));
      expect(await run(orgA, id)).toEqual({ status: "done" });
    });
  });

  describe("consent changes while the file is being read from storage", () => {
    it("makes no call when the mailbox is paused during the read", async () => {
      const id = await stage();
      storage.during = async () => {
        await db()
          .update(mailboxAccounts)
          .set({ enabled: false })
          .where(eq(mailboxAccounts.orgId, orgA));
      };
      expect(await run(orgA, id)).toEqual({ status: "stopped" });
      expect(ai.extract).not.toHaveBeenCalled();
      expect((await stateOf(id)).read.state).toBe("stopped");
    });

    it("makes no call when the mailbox is disconnected during the read", async () => {
      const id = await stage();
      storage.during = async () => {
        await db()
          .update(mailboxAccounts)
          .set({ enabled: false })
          .where(eq(mailboxAccounts.orgId, orgA));
        await db()
          .delete(mailboxAccounts)
          .where(eq(mailboxAccounts.orgId, orgA));
      };
      try {
        expect(await run(orgA, id)).toEqual({ status: "stopped" });
        expect(ai.extract).not.toHaveBeenCalled();
      } finally {
        // restore for the tests that follow
        await db().insert(mailboxAccounts).values({
          orgId: orgA,
          preset: "custom",
          host: "mail.example.test",
          port: 993,
          username: "u",
          passwordEncrypted: "x",
        });
      }
    });

    it("sends nothing when the mailbox is paused after the key was read, before the call goes out", async () => {
      const id = await stage();
      let sent = false;
      ai.extract.mockImplementation(async (...args: unknown[]) => {
        // The capability lookup inside the real function takes time.
        await db()
          .update(mailboxAccounts)
          .set({ enabled: false })
          .where(eq(mailboxAccounts.orgId, orgA));
        const beforeSend = args[6] as () => Promise<boolean>;
        if (!(await beforeSend())) throw new ExtractionDeclined();
        sent = true;
        return reading();
      });
      expect(await run(orgA, id)).toEqual({ status: "stopped" });
      expect(sent).toBe(false);
      expect((await stateOf(id)).read.state).toBe("stopped");
    });

    it("makes no call when AI is switched off during the read", async () => {
      const id = await stage();
      storage.during = async () => {
        ai.settings = { enabled: false, receiptExtractionEnabled: true };
      };
      expect(await run(orgA, id)).toEqual({ status: "no_ai" });
      expect(ai.extract).not.toHaveBeenCalled();
    });
  });

  describe("failures", () => {
    it("throws on a failed reading, and marks the row failed only on the last try", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(null);
      await expect(run(orgA, id, last)).rejects.toThrow("read_failed");
      expect((await stateOf(id)).read.state).toBe("pending");
      await expect(run(orgA, id, final)).rejects.toThrow("read_failed");
      expect((await stateOf(id)).read.state).toBe("failed");
      // No fourth call: a failed row is not read again.
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
      expect(ai.extract).toHaveBeenCalledTimes(2);
    });

    it("never lets a late failure overwrite incomplete", async () => {
      const id = await stage();
      await setReadState(orgA, id, "incomplete");
      expect(
        await setReadState(orgA, id, "failed", { from: ["pending"] }),
      ).toBe(false);
      expect((await stateOf(id)).read.state).toBe("incomplete");
    });

    it("passes on a code only when settling fails", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(reading({ documentNumber: "SECRET-INV-9" }));
      // A broken storage layer: the reading contains text we must not log.
      const spy = vi
        .spyOn(await import("@/lib/documents/complete"), "completeSourceRecord")
        .mockRejectedValue(new Error("boom SECRET-INV-9 Supplier SA"));
      try {
        await expect(run(orgA, id)).rejects.toThrow(/^settle_failed$/);
      } finally {
        spy.mockRestore();
      }
    });

    it("logs a code only when the provider throws text from the file", async () => {
      const id = await stage();
      ai.extract.mockRejectedValue(new Error("echo SECRET-INV-9 Supplier SA"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(run(orgA, id, last)).rejects.toThrow();
        const logged = warn.mock.calls.flat().join(" ");
        expect(logged).toContain("reading a file failed");
        expect(logged).not.toContain("SECRET-INV-9");
      } finally {
        warn.mockRestore();
      }
    });

    it("finishes a row whose reading was saved before a crash", async () => {
      const id = await stage();
      await db()
        .update(inboundDocuments)
        .set({
          amount: "50.00",
          issueDate: "2026-03-11",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboundDocuments.id, id));
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
      const row = await getStagedSource(orgA, id);
      expect(row?.matchedExpenseId).toBeTruthy();
      // Settling ran to an end, so the sweep must never settle it again.
      expect(
        (row?.rawPayloadJson as { read: { settled?: boolean } }).read.settled,
      ).toBe(true);
      expect(ai.extract).not.toHaveBeenCalled();
    });

    it("tries a read file again when settling left it with no expense and no flag", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(
        reading({ currency: "USD", documentNumber: "USD-7" }),
      );
      // The rate service is down for this one try: the file is read and
      // saved, but not drafted.
      vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
        new Error("rate service down"),
      );
      await expect(run(orgA, id)).rejects.toThrow(/^settle_failed$/);
      const left = await getStagedSource(orgA, id);
      expect(left?.matchedExpenseId).toBeNull();
      // The next try finishes it, without a second call to the model.
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
      const done = await getStagedSource(orgA, id);
      expect(done?.matchedExpenseId).toBeTruthy();
      expect(ai.extract).toHaveBeenCalledTimes(1);
    });

    it("leaves a file with no rate for its currency as a to-do, not a retry loop", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(
        reading({ currency: "RSD", documentNumber: "RSD-8" }),
      );
      expect(await run(orgA, id)).toEqual({ status: "done" });
      expect((await getStagedSource(orgA, id))?.matchedExpenseId).toBeNull();
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
    });
  });

  it("does nothing for another organisation's row or a bad payload", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading());
    expect(await run(orgB, id)).toEqual({ status: "skipped" });
    expect(ai.extract).not.toHaveBeenCalled();
    await expect(
      processSourceRecord({ orgId: "x", inboundDocumentId: id }, last),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(
      processSourceRecord(
        { orgId: orgA, inboundDocumentId: "../etc/passwd" },
        last,
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect((await stateOf(id)).read.state).toBe("pending");
  });

  it.each([
    ["the budget is used up", () => new AiBudgetExceededError()],
    ["a model has no price", () => new AiConfigError()],
  ])("fails at once, with no retry, when %s", async (_name, error) => {
    const id = await stage();
    ai.extract.mockRejectedValue(error());
    await expect(run(orgA, id)).rejects.toBeInstanceOf(UnrecoverableError);
    expect((await stateOf(id)).read.state).toBe("pending");
  });
});
