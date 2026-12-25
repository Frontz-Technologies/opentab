import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { oauthClient, proposals, users } from "@opentab/db/schema";
import { createExecutor } from "@/lib/capabilities";
import { registry } from "@/lib/capabilities/registry";
import {
  outcomeOf,
  viewOf,
  withdrawRows,
} from "@/lib/capabilities/proposals/store";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const THREAD = "77777777-7777-4777-8777-777777777777";
const OTHER_USER = "55555555-5555-4555-8555-555555555555";
const CONTACT = "99999999-9999-4999-8999-999999999999";

let db: Db;
let teardown: () => Promise<void>;

beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  await db.execute(
    sql`insert into ai_chat_thread (id, org_id, user_id, title, messages_json) values (${THREAD}, ${ORG}, ${USER}, 't', '[]')`,
  );
  await db
    .insert(users)
    .values({ id: OTHER_USER, email: "b@example.test", name: "B" });
});

afterEach(async () => {
  await teardown();
});

const execute = createExecutor(registry);
const web = () => ctxFor(db);

async function insertRow(over: Partial<typeof proposals.$inferInsert> = {}) {
  const [row] = await db
    .insert(proposals)
    .values({
      orgId: ORG,
      userId: USER,
      channel: "agent",
      actorKind: "agent",
      threadId: THREAD,
      capability: "update_contact",
      input: { id: CONTACT, email: "new@example.test" },
      diff: {
        email: { before: "old@example.test", after: "new@example.test" },
      },
      expiresAt: new Date(Date.now() + 86_400_000),
      // The table requires a decision time for every decided row.
      ...(over.status && over.status !== "pending"
        ? { decidedAt: new Date(), decidedBy: "user" }
        : {}),
      ...over,
    })
    .returning();
  return row;
}

const rowOf = async (id: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, id)))[0];

type Answer = { ok: boolean; data?: unknown; error?: { code: string } };
const get = (id: string) =>
  execute("get_proposal", { id }, web()) as Promise<Answer>;
const reject = (id: string, note?: string) =>
  execute("reject_proposal", { id, note }, web()) as Promise<Answer>;

describe("get_proposal", () => {
  it("reads an own pending proposal", async () => {
    const row = await insertRow();
    expect((await get(row.id)).data).toMatchObject({
      status: "pending",
      revision: 1,
      channel: "agent",
      clientName: null,
      clientHost: null,
      clientHostVerified: false,
      tooLarge: false,
      edited: [],
    });
  });

  it("another user's proposal of the same organisation is not found", async () => {
    const row = await insertRow({ userId: OTHER_USER, threadId: null });
    expect((await get(row.id)).error?.code).toBe("not_found");
  });

  it("an unknown id is not found", async () => {
    expect(
      (await get("88888888-8888-4888-8888-888888888888")).error?.code,
    ).toBe("not_found");
  });

  it("a pending proposal past its expiry reads as expired", async () => {
    const row = await insertRow({ expiresAt: new Date(Date.now() - 1000) });
    expect((await get(row.id)).data).toMatchObject({ status: "expired" });
  });

  it("the marker diff reads as too large", async () => {
    const row = await insertRow({
      diff: { $tooLarge: { before: null, after: true } },
    });
    expect((await get(row.id)).data).toMatchObject({ tooLarge: true });
  });

  it("an edited input is the input shown, and its changed fields are named", async () => {
    const row = await insertRow({
      editedInput: { id: CONTACT, email: "e@example.test" },
    });
    expect((await get(row.id)).data).toMatchObject({
      input: { id: CONTACT, email: "e@example.test" },
      edited: ["email"],
    });
  });

  it("an MCP proposal names the channel and a cleaned client name", async () => {
    await db.insert(oauthClient).values({
      id: "oc-1",
      clientId: "client-1",
      name: "  [Acme](https://x.test) <b>Books</b>\u202e",
      redirectUris: [],
    });
    const row = await insertRow({
      channel: "mcp",
      actorKind: "mcp_client",
      mcpClientId: "client-1",
      threadId: null,
    });
    const data = (await get(row.id)).data as {
      channel: string;
      clientName: string;
    };
    expect(data.channel).toBe("mcp");
    expect(data.clientName).toContain("Acme");
    expect(data.clientName).not.toMatch(/[<>[\]\u202e]|https?:/);
  });
});

describe("who proposed it, by host", () => {
  it("names the host of an app by its client id, whatever name it chose", async () => {
    await db.insert(oauthClient).values({
      id: "oc-2",
      clientId: "https://apps.example.test/client.json",
      name: "OpenTab Assistant",
      redirectUris: [],
    });
    const row = await insertRow({
      channel: "mcp",
      actorKind: "mcp_client",
      mcpClientId: "https://apps.example.test/client.json",
      threadId: null,
    });
    expect((await get(row.id)).data).toMatchObject({
      clientHost: "apps.example.test",
      clientName: "OpenTab Assistant",
    });
  });

  const hostOfClient = async (clientId: string) => {
    const row = await insertRow({
      channel: "mcp",
      actorKind: "mcp_client",
      mcpClientId: clientId,
      threadId: null,
    });
    return (await get(row.id)).data as {
      clientHost: string;
      clientHostVerified: boolean;
    };
  };

  it.each([
    ["https://www.evil.com/c.json", "www.evil.com"],
    ["https://xn--80ak6aa92e.com/c.json", "xn--80ak6aa92e.com"],
    ["https://app.example.test:8443/c.json", "app.example.test:8443"],
  ])("shows the host of %s as it is: %s", async (id, host) => {
    expect(await hostOfClient(id)).toMatchObject({
      clientHost: host,
      clientHostVerified: true,
    });
  });

  it("never shortens a long host, so its real end stays", async () => {
    const host = `trusted.com.${"a".repeat(70)}.evil.com`;
    expect((await hostOfClient(`https://${host}/c.json`)).clientHost).toBe(
      host,
    );
  });

  it("cleans a client id that is no URL and says it is not verified", async () => {
    const data = await hostOfClient("bad\u202Eclient[x](https://y.test)");
    expect(data.clientHostVerified).toBe(false);
    expect(data.clientHost).not.toMatch(/[\u202E<>[\]]|https?:/);
  });
});

describe("reject_proposal", () => {
  it("rejects a pending proposal with the note", async () => {
    const row = await insertRow();
    expect((await reject(row.id, "not now")).ok).toBe(true);
    expect(await rowOf(row.id)).toMatchObject({
      status: "rejected",
      decidedBy: "user",
      note: "not now",
      decidedAt: expect.any(Date),
    });
  });

  it("a decided proposal is a conflict and stays as it was", async () => {
    const row = await insertRow({ status: "done" });
    expect((await reject(row.id)).error?.code).toBe("conflict");
    expect(await rowOf(row.id)).toMatchObject({ status: "done", note: null });
  });

  it("an expired proposal is a conflict and stays pending", async () => {
    const row = await insertRow({ expiresAt: new Date(Date.now() - 1000) });
    expect((await reject(row.id)).error?.code).toBe("conflict");
    expect((await rowOf(row.id)).status).toBe("pending");
  });

  it("another user's proposal is not found and stays pending", async () => {
    const row = await insertRow({ userId: OTHER_USER, threadId: null });
    expect((await reject(row.id)).error?.code).toBe("not_found");
    expect((await rowOf(row.id)).status).toBe("pending");
  });

  it("a note over 500 characters is refused", async () => {
    const row = await insertRow();
    expect((await reject(row.id, "x".repeat(501))).error?.code).toBe(
      "invalid_input",
    );
  });
});

describe("what the model reads", () => {
  it.each([
    [
      { status: "rejected", note: "no" },
      false,
      { status: "rejected", note: "no" },
    ],
    [{ status: "withdrawn" }, false, { status: "withdrawn" }],
    [{ status: "pending" }, true, { status: "expired" }],
    [{ status: "pending" }, false, { status: "pending" }],
  ] as const)("%j (expired %s)", async (over, expired, want) => {
    const row = await insertRow(over);
    expect(outcomeOf(viewOf({ ...row, expired }))).toMatchObject(want);
  });

  it("a done proposal with a failed follow-up step carries its code", async () => {
    const row = await insertRow({ status: "done", error: "external_failed" });
    expect(outcomeOf(viewOf({ ...row, expired: false }))).toMatchObject({
      status: "done",
      error: "external_failed",
    });
  });
});

describe("withdrawRows", () => {
  it("withdraws the open proposals of this user in the thread, once", async () => {
    const mine = await insertRow();
    const decided = await insertRow({ status: "done" });
    const theirs = await insertRow({ userId: OTHER_USER });
    expect(await withdrawRows(db, web(), THREAD)).toBe(1);
    expect((await rowOf(mine.id)).status).toBe("withdrawn");
    expect((await rowOf(decided.id)).status).toBe("done");
    expect((await rowOf(theirs.id)).status).toBe("pending");
    expect(await withdrawRows(db, web(), THREAD)).toBe(0);
  });
});
