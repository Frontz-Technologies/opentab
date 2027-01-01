import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems, INBOX_ITEM_STATUS } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
// The real lookup as opentab_system; each scope then runs as opentab_app.
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);

import { getPdfCoverage, runDocumentFetchSweep } from "@/lib/document-fetch";
import { HostPacer } from "@/lib/document-fetch/host-pacing";
import type { safeFetch } from "@/lib/net-safety";
import { defineSystemJob } from "@/lib/jobs/define-job";
import { QUEUE } from "@/lib/jobs/types";
import { currentTenant } from "@/lib/tenancy";
import type { Job } from "bullmq";
import { systemRoleDb } from "./helpers/system-role-db";
import { seedFile } from "./helpers/documents-fixtures";
import { attachFetchedPdf } from "@/lib/worker/document-fetch";

const PDF = Buffer.from(`%PDF-1.4\n${"x".repeat(300)}\n%%EOF\n`, "latin1");

type Fetch = typeof safeFetch & ReturnType<typeof vi.fn>;
function server(
  handler: (url: string) => { status: number; body?: Buffer } | Error,
): Fetch {
  return vi.fn(async (url: string) => {
    expect(currentTenant(), "a fetch inside a transaction").toBeUndefined();
    const r = handler(url);
    if (r instanceof Error) throw r;
    return {
      status: r.status,
      headers: {},
      body: r.body ?? Buffer.alloc(0),
      url,
    };
  }) as unknown as Fetch;
}
const instant = () => new HostPacer(0, async () => undefined);
type Deps = Omit<Parameters<typeof runDocumentFetchSweep>[1], "attach">;
const sweep = (deps: Deps) =>
  defineSystemJob(QUEUE.DOCUMENT_FETCH, (jobs) =>
    runDocumentFetchSweep(jobs, { ...deps, attach: attachFetchedPdf }),
  )({} as Job);

describe("runDocumentFetchSweep", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "sweep-a");
    orgB = await seedOrg(ctx.db, "sweep-b");
  });
  afterAll(async () => {
    await teardown();
  });

  async function doc(
    orgId: string,
    link: string | null,
    over: Partial<typeof inboxItems.$inferInsert> = {},
  ) {
    n += 1;
    const bill = await seedBill(db(), orgId, {
      supplierInvoiceNumber: `TPY${n}`,
    });
    const [row] = await db()
      .insert(inboxItems)
      .values({
        direction: "purchase" as const,
        source: "mydata_received" as const,
        orgId,
        kind: "bill" as const,
        externalRef: `5000${n}`,
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: bill.id,
        rawPayloadJson: link ? { downloadingInvoiceUrl: link } : {},
        ...over,
      })
      .returning();
    return row;
  }
  const state = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
  async function reset() {
    await db().delete(inboxItems);
  }

  it("fetches due documents and leaves the rest alone", async () => {
    await reset();
    const due = await doc(orgA, "https://one.example/a");
    const noLink = await doc(orgA, null);
    const unlinked = await doc(orgA, "https://one.example/b", {
      status: INBOX_ITEM_STATUS.UNMATCHED,
      documentId: null,
    });
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.states).toEqual({ fetched: 1 });
    expect((await state(due.id)).pdfState).toBe("fetched");
    expect((await state(noLink.id)).pdfState).toBeNull();
    expect((await state(unlinked.id)).pdfState).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a slow organisation does not hold back another's documents", async () => {
    await reset();
    const slow = [];
    for (let i = 0; i < 10; i++) {
      slow.push(await doc(orgA, `https://slow.example/${i}`));
    }
    const quick = [
      await doc(orgB, "https://quick.example/1"),
      await doc(orgB, "https://quick.example/2"),
    ];
    // Each answer from the slow host takes 100 s of the sweep's 4 minutes.
    let clock = Date.now();
    const f = server((url) => {
      if (url.includes("slow.example")) clock += 100_000;
      return { status: 200, body: PDF };
    });
    await sweep({ fetchImpl: f, pacer: instant(), now: () => clock });
    for (const d of quick) {
      expect((await state(d.id)).pdfState).toBe("fetched");
    }
    const done = await Promise.all(slow.map((d) => state(d.id)));
    expect(done.filter((d) => d.pdfState === "fetched")).toHaveLength(3);
  });

  it("an organisation whose read fails does not stop the others", async () => {
    await reset();
    const broken = await doc(orgA, "https://a.example/1");
    const fine = await doc(orgB, "https://b.example/1");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await defineSystemJob(QUEUE.DOCUMENT_FETCH, (jobs) =>
      runDocumentFetchSweep(
        {
          system: jobs.system,
          forEachOrg: (ids, fn) =>
            jobs.forEachOrg(ids, (orgId, inOrg) =>
              fn(
                orgId,
                orgId === orgA
                  ? () => Promise.reject(new Error("read failed"))
                  : inOrg,
              ),
            ),
        },
        {
          fetchImpl: server(() => ({ status: 200, body: PDF })),
          pacer: instant(),
          attach: attachFetchedPdf,
        },
      ),
    )({} as Job);
    const lines = logged.mock.calls.map((c) => c.join(" "));
    logged.mockRestore();
    expect(res.failed).toBe(1);
    expect((await state(broken.id)).pdfState).toBeNull();
    expect((await state(fine.id)).pdfState).toBe("fetched");
    expect(
      lines.filter((l) => l.includes("jobs.org_failed") && l.includes(orgA)),
    ).toHaveLength(1);
  });

  it("a busy attach costs no try and is due again in minutes", async () => {
    await reset();
    const due = await doc(orgA, "https://busy.example/1", { pdfAttempts: 4 });
    const started = Date.now();

    await defineSystemJob(QUEUE.DOCUMENT_FETCH, (jobs) =>
      runDocumentFetchSweep(jobs, {
        fetchImpl: server(() => ({ status: 200, body: PDF })),
        pacer: instant(),
        attach: async () => "busy",
      }),
    )({} as Job);

    const row = await state(due.id);
    expect(row).toMatchObject({ pdfState: "pending", pdfAttempts: 4 });
    const wait = row.pdfNextAttemptAt!.getTime() - started;
    expect(wait).toBeGreaterThan(60_000);
    expect(wait).toBeLessThan(15 * 60_000);
  });

  it("asks nothing more of a busy organisation in the same sweep", async () => {
    await reset();
    for (let i = 0; i < 3; i++) await doc(orgA, `https://held.example/${i}`);
    await doc(orgB, "https://free.example/1");
    const f = server(() => ({ status: 200, body: PDF }));
    const attach = vi.fn(async (orgId: string) =>
      orgId === orgA ? ("busy" as const) : ("attached" as const),
    );

    await defineSystemJob(QUEUE.DOCUMENT_FETCH, (jobs) =>
      runDocumentFetchSweep(jobs, { fetchImpl: f, pacer: instant(), attach }),
    )({} as Job);

    expect(attach).toHaveBeenCalledTimes(2);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("gives no try back over a newer state", async () => {
    await reset();
    const due = await doc(orgA, "https://newer.example/1");

    await defineSystemJob(QUEUE.DOCUMENT_FETCH, (jobs) =>
      runDocumentFetchSweep(jobs, {
        fetchImpl: server(() => ({ status: 200, body: PDF })),
        pacer: instant(),
        attach: async () => {
          await db()
            .update(inboxItems)
            .set({ pdfState: "skipped", pdfAttempts: 0 })
            .where(eq(inboxItems.id, due.id));
          return "busy";
        },
      }),
    )({} as Job);

    expect(await state(due.id)).toMatchObject({
      pdfState: "skipped",
      pdfAttempts: 0,
    });
  });

  it("serves at most 10 documents per organisation, so a big org cannot starve another", async () => {
    await reset();
    for (let i = 0; i < 15; i++) await doc(orgA, `https://big.example/${i}`);
    const small = await doc(orgB, "https://small.example/1");
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.considered).toBe(11);
    expect(res.requests).toBe(11);
    expect((await state(small.id)).pdfState).toBe("fetched");
    const rows = await db().select().from(inboxItems);
    expect(rows.filter((r) => r.pdfState === "fetched")).toHaveLength(11);
  });

  it("a failing host does not use up the places of the same organisation's other documents", async () => {
    await reset();
    for (let i = 0; i < 50; i++) await doc(orgA, `https://down.example/${i}`);
    const healthy: Awaited<ReturnType<typeof doc>>[] = [];
    for (let i = 0; i < 12; i++) {
      healthy.push(await doc(orgA, `https://up.example/${i}`));
    }
    const f = server((url) =>
      url.includes("down.example")
        ? { status: 503 }
        : { status: 200, body: PDF },
    );
    const first = await sweep({
      fetchImpl: f,
      pacer: instant(),
    });
    expect(first.skippedHosts).toEqual(["down.example"]);
    const done = async () =>
      (await Promise.all(healthy.map((d) => state(d.id)))).filter(
        (d) => d.pdfState === "fetched",
      ).length;
    // The three real attempts on the failing host used 3 of the 10 places; the
    // 47 paused ones used none.
    expect(await done()).toBe(7);
    await sweep({ fetchImpl: f, pacer: instant() });
    expect(await done()).toBe(12);
  });

  it("stops at 40 requests per sweep and the rest wait for the next one", async () => {
    await reset();
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 10; j++) {
        const org = await seedOrg(db(), `cap-${i}-${j}-${Math.random()}`);
        await doc(org, `https://h${i}.example/${j}`);
      }
    }
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.requests).toBe(40);
    const second = await sweep({
      fetchImpl: f,
      pacer: instant(),
    });
    expect(second.requests).toBe(20);
  });

  it("makes one request for the same link in one organisation, not across organisations", async () => {
    await reset();
    const link = "https://same.example/x";
    await doc(orgA, link);
    await doc(orgA, link);
    await doc(orgB, link);
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.requests).toBe(2);
    expect(res.states).toEqual({ fetched: 3 });
  });

  it("skips a host after three transient failures, without counting attempts", async () => {
    await reset();
    const bad = [];
    for (let i = 0; i < 5; i++)
      bad.push(await doc(orgA, `https://down.example/${i}`));
    const ok = await doc(orgB, "https://up.example/1");
    const f = server((url) =>
      url.includes("down.example")
        ? { status: 503 }
        : { status: 200, body: PDF },
    );
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.skippedHosts).toEqual(["down.example"]);
    expect(res.requests).toBe(4);
    expect((await state(ok.id)).pdfState).toBe("fetched");
    const skipped = await Promise.all(bad.map((d) => state(d.id)));
    expect(skipped.filter((d) => d.pdfAttempts === 0)).toHaveLength(2);
    expect(skipped.every((d) => d.pdfState === "pending")).toBe(true);
    // Nothing is due again right away.
    const again = await sweep({
      fetchImpl: f,
      pacer: instant(),
    });
    expect(again.requests).toBe(0);
  });

  it("pausing a document of a failing host never overwrites one that just moved on", async () => {
    for (const settled of [
      {
        pdfState: "fetched",
        fileId: (await seedFile(db(), orgA)).id,
      },
      { pdfState: "failed", pdfAttempts: 5 },
      { pdfState: "skipped", pdfReason: "user_file" },
    ] satisfies Partial<typeof inboxItems.$inferInsert>[]) {
      await reset();
      const d = await doc(orgA, "https://down.example/1");
      // The state changes between the scan and the pause, as a second run would.
      class RacePacer extends HostPacer {
        override tripped(): boolean {
          void db()
            .update(inboxItems)
            .set(settled)
            .where(eq(inboxItems.id, d.id))
            .then(() => undefined);
          return true;
        }
      }
      await sweep({
        fetchImpl: server(() => ({ status: 200, body: PDF })),
        pacer: new RacePacer(0, async () => undefined),
      });
      const after = await state(d.id);
      expect(after.pdfState).toBe(settled.pdfState);
      expect(after.pdfNextAttemptAt).toBeNull();
    }
  });

  it("pausing a document of a failing host still delays one that is waiting", async () => {
    await reset();
    const d = await doc(orgA, "https://down.example/1");
    const pacer = instant();
    for (let i = 0; i < 3; i++) pacer.record("down.example", true);
    await sweep({
      fetchImpl: server(() => ({ status: 200, body: PDF })),
      pacer,
    });
    const after = await state(d.id);
    expect(after.pdfState).toBe("pending");
    expect(after.pdfAttempts).toBe(0);
    expect(after.pdfNextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("a blank or non-text link is never due and uses up no place", async () => {
    await reset();
    for (const value of ["", "   ", 12345, null]) {
      for (let i = 0; i < 5; i++) {
        await doc(orgA, "x", {
          rawPayloadJson: { downloadingInvoiceUrl: value },
        });
      }
    }
    const real: Awaited<ReturnType<typeof doc>>[] = [];
    for (let i = 0; i < 3; i++) {
      real.push(await doc(orgA, `https://real.example/${i}`));
    }
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.considered).toBe(3);
    expect(res.states).toEqual({ fetched: 3 });
    const rows = await db().select().from(inboxItems);
    expect(rows.filter((r) => r.pdfState === null)).toHaveLength(20);
  });

  it("a link made only of no-break space or byte order mark is blank and uses up no place", async () => {
    await reset();
    for (const value of [" ", "﻿", "  ﻿ "]) {
      for (let i = 0; i < 5; i++) {
        await doc(orgA, "x", {
          rawPayloadJson: { downloadingInvoiceUrl: value },
        });
      }
    }
    for (let i = 0; i < 3; i++) await doc(orgA, `https://real.example/${i}`);
    const f = server(() => ({ status: 200, body: PDF }));
    const res = await sweep({ fetchImpl: f, pacer: instant() });
    expect(res.considered).toBe(3);
    expect(res.states).toEqual({ fetched: 3 });
  });

  it("an organisation with more than the scan size of old documents cannot hide another's", async () => {
    await reset();
    const bill = await seedBill(db(), orgA);
    const old = new Date(Date.now() - 86_400_000);
    for (let start = 0; start < 520; start += 130) {
      await db()
        .insert(inboxItems)
        .values(
          Array.from({ length: 130 }, (_, i) => ({
            direction: "purchase" as const,
            source: "mydata_received" as const,
            orgId: orgA,
            kind: "bill" as const,
            externalRef: `old-${start + i}`,
            status: INBOX_ITEM_STATUS.MATCHED,
            documentId: bill.id,
            rawPayloadJson: {
              downloadingInvoiceUrl: `https://big.example/${start + i}`,
            },
            createdAt: old,
          })),
        );
    }
    const small = await doc(orgB, "https://small.example/1");
    const f = server(() => ({ status: 200, body: PDF }));
    await sweep({ fetchImpl: f, pacer: instant() });
    expect((await state(small.id)).pdfState).toBe("fetched");
  });

  it("makes at most 20 requests to one host per sweep; the rest wait for the next", async () => {
    await reset();
    for (let o = 0; o < 3; o++) {
      const org = await seedOrg(db(), `host-cap-${o}-${Math.random()}`);
      for (let i = 0; i < 10; i++) {
        await doc(org, `https://busy.example/${o}/${i}`);
      }
    }
    const f = server(() => ({ status: 200, body: PDF }));
    const first = await sweep({
      fetchImpl: f,
      pacer: instant(),
    });
    expect(first.requests).toBe(20);
    expect(first.states).toEqual({ fetched: 20 });
    const second = await sweep({
      fetchImpl: f,
      pacer: instant(),
    });
    expect(second.requests).toBe(10);
  });

  it("one document that always fails does not block the others", async () => {
    await reset();
    const broken = await doc(orgA, "https://broken.example/1");
    const fine = await doc(orgA, "https://fine.example/1");
    const f = server((url) =>
      url.includes("broken")
        ? new Error("ECONNRESET")
        : { status: 200, body: PDF },
    );
    await sweep({ fetchImpl: f, pacer: instant() });
    expect((await state(broken.id)).pdfState).toBe("pending");
    expect((await state(fine.id)).pdfState).toBe("fetched");
  });

  it("getPdfCoverage counts fetched of linked, from the database", async () => {
    await reset();
    await doc(orgA, "https://ok.example/1");
    await doc(orgA, "https://page.example/1");
    await doc(orgA, "http://plain.example/1");
    await doc(orgA, null);
    await doc(orgB, "https://ok.example/2");
    const f = server((url) =>
      url.includes("page.example")
        ? { status: 403 }
        : { status: 200, body: PDF },
    );
    await sweep({ fetchImpl: f, pacer: instant() });
    expect(await getPdfCoverage(orgA)).toEqual({
      withLink: 3,
      fetched: 1,
      pending: 0,
      failed: 0,
      unavailable: { login_required: 1 },
      blocked: { not_https: 1 },
      topHosts: [{ host: "page.example", count: 1 }],
    });
    expect((await getPdfCoverage(orgB)).withLink).toBe(1);
    expect((await getPdfCoverage("nope")).withLink).toBe(0);
  });
});
