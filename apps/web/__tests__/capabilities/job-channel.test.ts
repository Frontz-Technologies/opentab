import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { turn } = vi.hoisted(() => ({ turn: { held: false } }));
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (turn.held) throw new real.OrgLockTimeoutError();
      return real.takeOrgTurn(...args);
    },
  };
});

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  auditEvents,
  documentAttachments,
  files,
  inboxItems,
  organisations,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { testOrg, type TestDatabase } from "@opentab/db/test-utils";
import {
  contextForJob,
  execute,
  type ExecutionContext,
} from "@/lib/capabilities";
import { QUEUE } from "@/lib/jobs";
import { attachFetchedPdf } from "@/lib/worker/document-fetch";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  createContactDef,
  ctxFor,
  executorFor,
  ORG,
  setupDb,
  USER,
} from "../helpers/capability-fixtures";
import { seedBill } from "../helpers/purchase-view";

const OTHER = randomUUID();
const NAME = "attach_source_document";

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .insert(organisations)
    .values(testOrg({ id: OTHER, name: "Other", slug: "other" }));
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.execute(sql`delete from audit_event`);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const rows = () => db.select().from(auditEvents);
const job = (orgId = ORG) => contextForJob(orgId, QUEUE.DOCUMENT_FETCH, db);

/** A linked record with its bill, and a stored file of the same organisation. */
async function linked(orgId = ORG) {
  const bill = await seedBill(db as unknown as TestDatabase, orgId);
  const [item] = await db
    .insert(inboxItems)
    .values({
      orgId,
      direction: "purchase",
      source: "mydata_received",
      kind: "bill",
      externalRef: randomUUID(),
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: bill.id,
    })
    .returning();
  const [file] = await db
    .insert(files)
    .values({
      orgId,
      storageKey: `${orgId}/${randomUUID()}`,
      originalName: "a.pdf",
      mimeType: "application/pdf",
      size: 3,
      sha256: randomUUID().replaceAll("-", "").repeat(2),
      storedAt: new Date(),
    })
    .returning();
  return { bill, item, input: { inboxItemId: item.id, fileId: file.id } };
}
const attachedTo = (documentId: string) =>
  db
    .select()
    .from(documentAttachments)
    .where(eq(documentAttachments.documentId, documentId));

describe("a background job's context", () => {
  it("is the system principal of one organisation, with no user", async () => {
    const ctx = await job();
    expect(ctx).toMatchObject({
      channel: "job",
      actor: { kind: "system", job: "document-fetch" },
      principal: { orgId: ORG, userId: null, role: "system", demo: false },
    });
  });

  it("says which organisation does not exist", async () => {
    const gone = randomUUID();
    await expect(job(gone)).rejects.toThrow(`${gone} does not exist`);
  });

  it("takes the demo flag from the organisation", async () => {
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, OTHER));
    expect((await job(OTHER)).principal.demo).toBe(true);
  });
});

describe("attach_source_document", () => {
  it("writes one audit row with the document, the job and the record", async () => {
    const { bill, item, input } = await linked();
    const ctx = await job();
    expect(await execute(NAME, input, ctx)).toMatchObject({
      ok: true,
      data: { kind: "attached", documentId: bill.id },
    });
    // The same job delivered twice.
    expect(await execute(NAME, input, ctx)).toMatchObject({
      ok: true,
      data: { kind: "already_has_file" },
    });
    expect(await attachedTo(bill.id)).toHaveLength(1);
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      actorKind: "system",
      userId: null,
      channel: "job",
      capability: NAME,
      entity: "bill",
      entityId: bill.id,
      causeJob: "document-fetch",
      causeInboxItemId: item.id,
      outcome: "ok",
    });
  });

  it("answers busy to the fetch job while another holds the turn", async () => {
    const { item, input } = await linked();
    turn.held = true;
    try {
      expect(await attachFetchedPdf(ORG, item.id, input.fileId)).toBe("busy");
    } finally {
      turn.held = false;
    }
    expect(await rows()).toEqual([]);
  });

  it("writes no row when nothing changed", async () => {
    const { item, input } = await linked();
    await db
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED, documentId: null })
      .where(eq(inboxItems.id, item.id));
    expect(await execute(NAME, input, await job())).toMatchObject({
      data: { kind: "gone" },
    });
    expect(await rows()).toEqual([]);
  });

  it("refuses another organisation's record and file", async () => {
    const mine = await linked();
    const theirs = await linked(OTHER);
    for (const input of [
      theirs.input,
      { ...mine.input, fileId: theirs.input.fileId },
    ]) {
      expect(await execute(NAME, input, await job())).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    }
    expect(await attachedTo(theirs.bill.id)).toHaveLength(0);
    expect(await attachedTo(mine.bill.id)).toHaveLength(0);
    // The refusal names the record that was asked for, and no document.
    expect(await rows()).toMatchObject([
      { outcome: "not_found", causeInboxItemId: theirs.item.id },
      { outcome: "not_found", causeInboxItemId: mine.item.id, entityId: null },
    ]);
  });

  it.each(["web", "agent", "mcp"] as const)(
    "is not there on %s",
    async (channel) => {
      const { bill, input } = await linked();
      expect(await execute(NAME, input, ctxFor(db, { channel }))).toMatchObject(
        { ok: false, error: { code: "unavailable" } },
      );
      expect(await attachedTo(bill.id)).toHaveLength(0);
    },
  );
});

describe("the system role", () => {
  const onChannel = (channel: "web" | "agent" | "mcp"): ExecutionContext =>
    ctxFor(db, { channel, role: "system" });

  it.each(["web", "agent", "mcp"] as const)(
    "is refused on %s",
    async (channel) => {
      const run = executorFor(createContactDef());
      expect(
        await run("create_contact", { name: "A" }, onChannel(channel)),
      ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    },
  );

  it("needs a job with no user", async () => {
    const run = executorFor(createContactDef({ surfaces: ["job"] }));
    const ctx = ctxFor(db, { channel: "job" });
    expect(
      await run(
        "create_contact",
        { name: "A" },
        { ...ctx, principal: { ...ctx.principal, userId: USER } },
      ),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  it("is the only role of the job channel", async () => {
    const run = executorFor(createContactDef({ surfaces: ["job"] }));
    expect(
      await run(
        "create_contact",
        { name: "A" },
        ctxFor(db, { channel: "job", role: "owner" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });
});

describe("a definition that answers no audit row", () => {
  const silent = () =>
    executorFor(
      createContactDef({ surfaces: ["web", "job"], audit: () => null }),
    );

  it("writes none for a job", async () => {
    const result = await silent()(
      "create_contact",
      { name: "A" },
      ctxFor(db, { channel: "job" }),
    );
    expect(result.ok).toBe(true);
    expect(await rows()).toEqual([]);
  });

  it("is refused for a person: the write rolls back", async () => {
    const before = await db.execute(sql`select count(*) from contact`);
    const result = await silent()("create_contact", { name: "A" }, ctxFor(db));
    expect(result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(await db.execute(sql`select count(*) from contact`)).toEqual(before);
  });
});

describe("the audit table", () => {
  const row = {
    orgId: ORG,
    channel: "job",
    capability: NAME,
    entity: "bill",
    outcome: "ok",
  };

  it.each([
    { actorKind: "system" },
    { actorKind: "user", channel: "web", causeJob: "document-fetch" },
  ])("names a job for the system actor and no other: %o", async (over) => {
    await expect(
      db.insert(auditEvents).values({ ...row, ...over }),
    ).rejects.toMatchObject({
      cause: { constraint: "audit_event_cause_job_check" },
    });
  });
});
