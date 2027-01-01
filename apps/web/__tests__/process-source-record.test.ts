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
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
  mailboxAccounts,
  organisations,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, files, storage, ai, turn } = vi.hoisted(() => ({
  /** How many more times the organisation's turn is not free. */
  turn: { busy: 0, free: 0 },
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
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  const wait = () => {
    if (turn.free-- <= 0 && turn.busy-- > 0)
      throw new real.OrgLockTimeoutError();
  };
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      wait();
      return real.takeOrgTurn(...args);
    },
  };
});
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (key, bytes) => files.set(key, bytes),
    {
      getFile: vi.fn(async (key: string) => {
        await storage.during?.();
        return files.get(key);
      }),
    },
  ),
);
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
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { getFxRateWithFallback } from "@/lib/fx";
import { ExtractionDeclined } from "@/lib/expenses/ai-extraction";
import { processSourceRecord } from "@/lib/worker/process-source-record";
import {
  getStagedSource,
  savedPaidProof,
  savedPaymentQuote,
  savedTotal,
  stageSourceFile,
  claimUnsettledSources,
  setReadState,
} from "@/lib/inbox";
import { createBillFromRecord } from "./helpers/inbox-writers";
import { orgScope } from "./helpers/org-scope";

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
  const billOf = async (id: string | null | undefined) =>
    (
      await db()
        .select()
        .from(documents)
        .where(eq(documents.id, id as string))
    )[0];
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
    turn.busy = 0;
    turn.free = 0;
    await db()
      .update(mailboxAccounts)
      .set({ enabled: true })
      .where(eq(mailboxAccounts.orgId, orgA));
  });

  async function stage(org = orgA) {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 file ${n}`);
    const out = await stageSourceFile(orgScope(db(), org), org, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `ref-${n}`,
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    return out.inboxItemId;
  }
  const run = (org: string, id: string, opts = last) =>
    processSourceRecord(
      { orgId: org, inboxItemId: id },
      { ...opts, inOrg: orgScope(db(), org) },
    );
  const stateOf = async (id: string) =>
    (await getStagedSource(db(), orgA, id))?.rawPayloadJson as {
      read: { state: string };
    };

  it("turns a good reading into one bill from the mail", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading());
    expect(await run(orgA, id)).toEqual({ status: "done" });
    const row = await getStagedSource(db(), orgA, id);
    expect(await billOf(row?.documentId)).toMatchObject({
      origin: "mailbox",
      payableTotal: "124.00",
    });
    // A second run changes nothing and makes no second call.
    expect(await run(orgA, id)).toEqual({ status: "skipped" });
    expect(ai.extract).toHaveBeenCalledTimes(1);
  });

  it("keeps the approved proof of payment beside the amount, and only the approved one", async () => {
    const proofAfter = async (over: Record<string, unknown>) => {
      const id = await stage();
      ai.extract.mockResolvedValue(reading(over));
      expect(await run(orgA, id)).toEqual({ status: "done" });
      return savedPaidProof(
        (await getStagedSource(db(), orgA, id))?.rawPayloadJson,
      );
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

  it("pays by a receipt of the company's next day, late in the UTC evening", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await db()
      .update(organisations)
      .set({ timeZone: "Europe/Athens" })
      .where(eq(organisations.id, orgA));
    // 00:30 on 1 January in Greece.
    vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
    try {
      const id = await stage();
      ai.extract.mockResolvedValue(
        reading({
          date: "2027-01-01",
          documentNumber: "NY-1",
          paymentStatus: "paid_in_full",
          paymentProof: "CASH 124.00 01/01/2027",
          paymentDemand: "",
        }),
      );
      expect(await run(orgA, id)).toEqual({ status: "done" });
      const row = await getStagedSource(db(), orgA, id);
      expect(await billOf(row?.documentId)).toMatchObject({
        paidTotal: "124.00",
      });
    } finally {
      vi.useRealTimers();
    }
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
    const row = await getStagedSource(db(), orgA, id);
    expect(row).toMatchObject({ kind: "bill", isReceipt: true });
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

  it("keeps a file the model calls not an invoice, ignored, with the file", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ documentType: "other" }));
    expect(await run(orgA, id)).toEqual({ status: "not_invoice" });
    expect(await getStagedSource(db(), orgA, id)).toMatchObject({
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "not_invoice",
      documentId: null,
    });
    expect((await getStagedSource(db(), orgA, id))?.storageKey).toBeTruthy();
  });

  it("makes a partial or implausible reading a to-do, not an expense", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ totalAmount: "abc" }));
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    expect((await stateOf(id)).read.state).toBe("incomplete");
    expect((await getStagedSource(db(), orgA, id))?.documentId).toBeNull();
    expect(await run(orgA, id)).toEqual({ status: "skipped" });
  });

  it("keeps what was usable from an incomplete reading, and books nothing from it", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(
      reading({ date: null, documentNumber: "UNIQ-1" }),
    );
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    const row = await getStagedSource(db(), orgA, id);
    expect(row).toMatchObject({
      amount: null,
      counterpartyName: "Supplier SA",
      documentNumber: "UNIQ-1",
      currency: "EUR",
    });
    expect(row?.counterpartyTaxId).toBeTruthy();
    expect(savedTotal(row?.rawPayloadJson)).toBe("124");
    expect(await createBillFromRecord(orgA, id)).toEqual({
      kind: "unsupported",
      reason: "incomplete",
    });
  });

  it("Create expense on a half-read file books nothing: a duplicate, a credit note, a currency without a rate", async () => {
    // The same supplier, number and total already is an expense (first test).
    const dup = await stage();
    ai.extract.mockResolvedValue(reading({ date: null }));
    await run(orgA, dup);
    expect(await createBillFromRecord(orgA, dup)).toMatchObject({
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
    expect(await createBillFromRecord(orgA, credit)).toEqual({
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
    expect(await createBillFromRecord(orgA, rsd)).toEqual({
      kind: "unsupported",
      reason: "incomplete",
    });
  });

  it("does not keep a total that is ambiguous", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading({ totalAmount: "1,234" }));
    expect(await run(orgA, id)).toEqual({ status: "incomplete" });
    expect(
      savedTotal((await getStagedSource(db(), orgA, id))?.rawPayloadJson),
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

    it("keeps a file that had no rate to be settled, and the next run books it", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(
        reading({ currency: "USD", documentNumber: "USD-7" }),
      );
      vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
        new Error("rate service down"),
      );
      expect(await run(orgA, id)).toEqual({ status: "done" });
      const left = await getStagedSource(db(), orgA, id);
      expect(left).toMatchObject({ documentId: null, toBeSettled: true });
      // The sweep queues it again; the model is not called twice.
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
      const done = await getStagedSource(db(), orgA, id);
      expect(done?.documentId).toBeTruthy();
      expect(ai.extract).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["a full reading", reading(), "done"],
      ["a half reading", reading({ totalAmount: null }), "incomplete"],
    ])(
      "saves %s again without the model while the turn is busy",
      async (_name, data, status) => {
        const id = await stage();
        ai.extract.mockResolvedValue(data);
        turn.busy = 1;
        expect(await run(orgA, id, final)).toEqual({ status });
        expect(ai.extract).toHaveBeenCalledTimes(1);

        const waiting = await stage();
        turn.busy = 99;
        expect(await run(orgA, waiting, final)).toEqual({ status: "busy" });
        expect((await stateOf(waiting)).read.state).toBe("pending");
        expect(ai.extract).toHaveBeenCalledTimes(2);
      },
    );

    it("returns busy, never failed, when the booking after a saved reading is busy", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(reading({ documentNumber: "BUSY-1" }));
      // The save gets its turn, the booking does not.
      turn.free = 1;
      turn.busy = 99;
      expect(await run(orgA, id)).toEqual({ status: "busy" });
      expect((await stateOf(id)).read.state).toBe("done");
    });

    it("gives the sweep's try back when the booking is busy", async () => {
      const id = await stage();
      await db()
        .update(inboxItems)
        .set({
          amount: "50.00",
          issueDate: "2026-03-11",
          currency: "EUR",
          rawPayloadJson: { read: { state: "done", tries: 1 } },
        })
        .where(eq(inboxItems.id, id));
      turn.busy = 99;
      expect(await run(orgA, id)).toEqual({ status: "busy" });
      expect((await stateOf(id)).read).toMatchObject({ tries: 0 });
    });

    it("is not queued again by the sweep once it is decided", async () => {
      const id = await stage();
      const set = (toBeSettled: boolean) =>
        db()
          .update(inboxItems)
          .set({
            amount: "50.00",
            toBeSettled,
            rawPayloadJson: { read: { state: "done" } },
          })
          .where(eq(inboxItems.id, id));
      const later = new Date(Date.now() + 60_000);
      await set(false);
      expect(await claimUnsettledSources(db(), orgA, later)).not.toContain(id);
      await set(true);
      expect(await claimUnsettledSources(db(), orgA, later)).toContain(id);
    });

    it("never lets a late failure overwrite incomplete", async () => {
      const id = await stage();
      await setReadState(db(), orgA, id, "incomplete");
      expect(
        await setReadState(db(), orgA, id, "failed", { from: ["pending"] }),
      ).toBe(false);
      expect((await stateOf(id)).read.state).toBe("incomplete");
    });

    it("passes on a code only when settling fails", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(reading({ documentNumber: "SECRET-INV-9" }));
      // A broken storage layer: the reading contains text we must not log.
      const spy = vi
        .spyOn(await import("@/lib/inbox/complete"), "completeSourceRecord")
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
        .update(inboxItems)
        .set({
          amount: "50.00",
          issueDate: "2026-03-11",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboxItems.id, id));
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
      const row = await getStagedSource(db(), orgA, id);
      expect(row?.documentId).toBeTruthy();
      // Decided, so the sweep must never settle it again.
      expect(row?.toBeSettled).toBe(false);
      expect(ai.extract).not.toHaveBeenCalled();
    });

    it("leaves a file with no rate for its currency as a to-do, not a retry loop", async () => {
      const id = await stage();
      ai.extract.mockResolvedValue(
        reading({ currency: "RSD", documentNumber: "RSD-8" }),
      );
      expect(await run(orgA, id)).toEqual({ status: "done" });
      expect((await getStagedSource(db(), orgA, id))?.documentId).toBeNull();
      expect(await run(orgA, id)).toEqual({ status: "skipped" });
    });
  });

  it("does nothing for another organisation's row or a bad payload", async () => {
    const id = await stage();
    ai.extract.mockResolvedValue(reading());
    expect(await run(orgB, id)).toEqual({ status: "skipped" });
    expect(ai.extract).not.toHaveBeenCalled();
    await expect(
      processSourceRecord(
        { orgId: "x", inboxItemId: id },
        { ...last, inOrg: orgScope(db(), "x") },
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(
      processSourceRecord(
        { orgId: orgA, inboxItemId: "../etc/passwd" },
        { ...last, inOrg: orgScope(db(), orgA) },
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
