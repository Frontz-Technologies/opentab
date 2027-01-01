import { randomUUID } from "node:crypto";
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
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { sql } from "drizzle-orm";
import { auditEvents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { testOrg } from "@opentab/db/test-utils";
import { contextForJob, execute } from "@/lib/capabilities";
import { ingestSourceRecord } from "@/lib/inbox";
import { QUEUE } from "@/lib/jobs";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";
import { sourceRecord } from "../helpers/documents-fixtures";

const OTHER = randomUUID();
const NAME = "book_source_record";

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
});

const rows = () => db.select().from(auditEvents);
const job = (orgId = ORG) =>
  contextForJob(orgId, QUEUE.PROCESS_SOURCE_RECORD, db);

/** A record stored and not booked yet. */
async function stored() {
  const ref = randomUUID();
  const out = await ingestSourceRecord(
    ORG,
    sourceRecord({ externalRef: ref, documentNumber: ref.slice(0, 8) }),
    {},
    async () => null,
  );
  return { inboxItemId: out.inboxItemId };
}

describe(NAME, () => {
  it("writes one audit row with the bill and the record, and none on a repeat", async () => {
    const input = await stored();
    const first = await execute(NAME, input, await job());
    expect(first).toMatchObject({ ok: true, data: { kind: "created" } });
    const data = first.ok ? (first.data as { expenseId: string }) : null;

    const again = await execute(NAME, input, await job());
    expect(again).toMatchObject({ ok: true, data: { kind: "unchanged" } });

    expect(await rows()).toMatchObject([
      {
        capability: NAME,
        entity: "bill",
        entityId: data!.expenseId,
        causeInboxItemId: input.inboxItemId,
        causeJob: QUEUE.PROCESS_SOURCE_RECORD,
        outcome: "ok",
      },
    ]);
  });

  it.each(["web", "agent", "mcp"] as const)(
    "is unavailable on %s",
    async (channel) => {
      const input = await stored();
      const res = await execute(NAME, input, ctxFor(db, { channel }));
      expect(res).toMatchObject({ ok: false, error: { code: "unavailable" } });
    },
  );

  it("does not find another organisation's record", async () => {
    const input = await stored();
    const res = await execute(NAME, input, await job(OTHER));
    expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
