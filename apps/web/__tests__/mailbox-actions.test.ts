import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  organisations,
  mailboxAccounts,
  connectorSyncStates,
} from "@opentab/db/schema";
import { resetServer, server } from "./helpers/fake-imap";
import { seedMailboxSync } from "./helpers/mailbox-sync";
import { forgetLookupKeys, recordLookupKeys } from "./helpers/lookup-keys";

// The settings page actions: owner or admin only, the org from the session,
// and the password never in a result.

const { dbHolder, getSessionMock, lookupMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  lookupMock: vi.fn(),
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import {
  disconnectMailbox as disconnectAction,
  saveMailbox as saveAction,
  testMailbox as testAction,
} from "@/app/(app)/settings/integrations/mailbox/actions";
import { mailboxCodeOf } from "@/app/(app)/settings/integrations/mailbox/error-message";
import type { CapabilityResult } from "@/lib/capabilities";
import { currentTenant } from "@/lib/tenancy";
import { sql } from "drizzle-orm";

/** What the form sees: the old words, from the capability result. */
const words = <T>(r: CapabilityResult<T>) =>
  r.ok
    ? { ok: true as const, ...(r.data as object) }
    : { ok: false as const, code: mailboxCodeOf(r.error) };
const saveMailbox = async (i: unknown) => {
  const r = await saveAction(i);
  return r.ok ? { ok: true as const } : words(r);
};
const disconnectMailbox = async () => {
  const r = await disconnectAction();
  return r.ok ? { ok: true as const } : words(r);
};
const CONNECTION = ["host", "port", "security", "username", "password"];
const testMailbox = async (i: Record<string, unknown>) =>
  words(
    await testAction(
      Object.fromEntries(
        Object.entries(i).filter(([k]) => CONNECTION.includes(k)),
      ),
    ),
  );

const PASSWORD = 'p@ss "quoted" w0rd-ünï-9f3a';
const HOST = "imap.acme-books.test";

const form = {
  preset: "custom",
  host: HOST,
  port: 993,
  security: "tls",
  username: "robot@acme-books.test",
  password: PASSWORD,
  folder: "INBOX",
  enabled: false,
  maxAgeDays: 60,
};

describe("mailbox settings actions", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  async function newOrg(): Promise<string> {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: `Org ${n}`, slug: `mbx-act-${n}` }))
      .returning();
    return org.id;
  }

  const asRole = (role: string, orgId: string) =>
    getSessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      org: { id: orgId },
      role,
    });

  async function rows(orgId: string) {
    return dbHolder.current
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = "ab".repeat(32);
    resetServer();
    getSessionMock.mockReset();
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  it("refuses everyone but an owner or admin, and signed-out callers", async () => {
    const orgId = await newOrg();
    for (const role of ["member", "accountant"]) {
      asRole(role, orgId);
      expect(await saveMailbox(form)).toEqual({ ok: false, code: "forbidden" });
      expect(await testMailbox(form)).toEqual({ ok: false, code: "forbidden" });
      expect(await disconnectMailbox()).toEqual({
        ok: false,
        code: "forbidden",
      });
    }
    getSessionMock.mockResolvedValue(null);
    await expect(saveMailbox(form)).rejects.toThrow("Unauthorized");
    expect(await rows(orgId)).toHaveLength(0);
    expect(server.constructed).toHaveLength(0);
  });

  it("saves for an owner and an admin without returning the password", async () => {
    for (const role of ["owner", "admin"]) {
      const orgId = await newOrg();
      asRole(role, orgId);
      const result = await saveMailbox(form);
      expect(result).toEqual({ ok: true });
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
      const [row] = await rows(orgId);
      expect(row.enabled).toBe(false);
      expect(row.passwordEncrypted).not.toContain(PASSWORD);
    }
  });

  it("refuses a changed host with a blank password and keeps the account", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    await saveMailbox(form);
    const result = await saveMailbox({
      ...form,
      host: "other.acme-books.test",
      password: "",
    });
    expect(result).toEqual({ ok: false, code: "password_required" });
    expect((await rows(orgId))[0].host).toBe(HOST);
  });

  it("keeps the saved password for a blank field when nothing moved", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    await saveMailbox(form);
    const before = (await rows(orgId))[0].passwordEncrypted;
    expect(
      await saveMailbox({ ...form, password: "", folder: "Bills" }),
    ).toEqual({ ok: true });
    const [row] = await rows(orgId);
    expect(row.passwordEncrypted).toBe(before);
    expect(row.folder).toBe("Bills");
  });

  it("never changes paused or running when an existing mailbox is saved", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    await saveMailbox({ ...form, enabled: true });
    const pause = (enabled: boolean) =>
      dbHolder.current
        .update(mailboxAccounts)
        .set({ enabled })
        .where(eq(mailboxAccounts.orgId, orgId));

    // A stale form, or a second tab, still says enabled: true.
    await pause(false);
    await saveMailbox({ ...form, password: "", enabled: true, maxAgeDays: 30 });
    expect((await rows(orgId))[0].enabled).toBe(false);
    await saveMailbox({ ...form, enabled: true, maxAgeDays: 20 });
    expect((await rows(orgId))[0].enabled).toBe(false);
    expect((await rows(orgId))[0].maxAgeDays).toBe(20);

    await pause(true);
    await saveMailbox({ ...form, password: "", enabled: false });
    expect((await rows(orgId))[0].enabled).toBe(true);
  });

  it("rejects bad input and unsafe hosts before any connection", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    expect(await saveMailbox({ ...form, port: "abc" })).toEqual({
      ok: false,
      code: "invalid_input",
    });
    expect(await saveMailbox("nope")).toEqual({
      ok: false,
      code: "invalid_input",
    });
    expect(await testMailbox({ ...form, host: "127.0.0.1" })).toEqual({
      ok: false,
      code: "unsafe_host",
    });
    expect(await saveMailbox({ ...form, port: 1143 })).toEqual({
      ok: false,
      code: "invalid_port",
    });
    expect(server.constructed).toHaveLength(0);
  });

  it("refuses to save a loopback, private or private-resolving host, as Test does", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    const unsafe = { ok: false, code: "unsafe_host" };
    expect(await saveMailbox({ ...form, host: "127.0.0.1" })).toEqual(unsafe);
    expect(await saveMailbox({ ...form, host: "192.168.1.20" })).toEqual(
      unsafe,
    );
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
    expect(
      await saveMailbox({ ...form, host: "mail.acme-books.test" }),
    ).toEqual(unsafe);
    expect(await rows(orgId)).toHaveLength(0);
    // The same name resolving to a public address saves.
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    expect(
      await saveMailbox({ ...form, host: "mail.acme-books.test" }),
    ).toEqual({ ok: true });
  });

  it("lists folders with counts, and an auth failure echoes nothing", async () => {
    const orgId = await newOrg();
    asRole("owner", orgId);
    server.folders = [
      { path: "INBOX", status: { messages: 3 } },
      { path: "Invoices", status: { messages: 12 } },
    ];
    const ok = await testMailbox(form);
    expect(ok).toEqual({
      ok: true,
      truncated: false,
      folders: [
        { path: "INBOX", messages: 3 },
        { path: "Invoices", messages: 12 },
      ],
    });

    const other = await newOrg();
    asRole("owner", other);
    server.connectError = {
      authenticationFailed: true,
      responseText: `bad login ${PASSWORD}`,
    };
    const bad = await testMailbox(form);
    expect(bad).toEqual({ ok: false, code: "auth_failed" });
    expect(JSON.stringify(bad)).not.toContain(PASSWORD);
  });

  it("disconnects only the caller's own mailbox and its sync row", async () => {
    const mine = await newOrg();
    const theirs = await newOrg();
    asRole("owner", theirs);
    await saveMailbox(form);
    asRole("owner", mine);
    await saveMailbox(form);
    const [account] = await rows(mine);
    await seedMailboxSync(dbHolder.current, mine, { accountId: account.id });

    expect(await disconnectMailbox()).toEqual({ ok: true });
    expect(await rows(mine)).toHaveLength(0);
    expect(
      await dbHolder.current
        .select()
        .from(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, mine)),
    ).toHaveLength(0);
    expect(await rows(theirs)).toHaveLength(1);
  });
  describe("the organisation's share of name lookups", () => {
    afterEach(forgetLookupKeys);

    it("is used by the save and by Test", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      const keys = recordLookupKeys();
      await saveMailbox(form);
      await testMailbox(form);
      expect(keys).toEqual([orgId, orgId]);
    });

    it("is used by Test with the saved password", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      expect(await saveMailbox(form)).toEqual({ ok: true });
      const keys = recordLookupKeys();
      expect(await testMailbox({ ...form, password: "" })).toMatchObject({
        ok: true,
      });
      expect(keys).toEqual([orgId]);
    });
  });

  describe("a name lookup that waits too long", () => {
    const slow = () =>
      Object.assign(new Error("DNS lookup timed out"), { code: "ETIMEDOUT" });

    it("makes Test answer timeout and refuses nothing else", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      lookupMock.mockRejectedValue(slow());
      expect(await testMailbox(form)).toEqual({ ok: false, code: "timeout" });
    });

    it("makes Test answer timeout when the resolver says try again later", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      lookupMock.mockRejectedValue(
        Object.assign(new Error("getaddrinfo EAI_AGAIN"), {
          code: "EAI_AGAIN",
        }),
      );
      expect(await testMailbox(form)).toEqual({ ok: false, code: "timeout" });
    });

    it("still saves the mailbox, and a private address is still refused", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      lookupMock.mockRejectedValue(slow());
      expect(await saveMailbox(form)).toEqual({ ok: true });
      expect(await rows(orgId)).toHaveLength(1);

      const other = await newOrg();
      asRole("owner", other);
      lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
      expect(await saveMailbox(form)).toMatchObject({ ok: false });
      expect(await rows(other)).toHaveLength(0);
    });

    it("opens no transaction and takes no lock while the save waits", async () => {
      const orgId = await newOrg();
      asRole("owner", orgId);
      let answer: () => void = () => {};
      let tenantDuringLookup: unknown = "unset";
      let locksDuringLookup = -1;
      lookupMock.mockImplementationOnce(async () => {
        tenantDuringLookup = currentTenant();
        const held = await dbHolder.current.execute(
          sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`,
        );
        locksDuringLookup = (held.rows[0] as { n: number }).n;
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return [{ address: "93.184.216.34", family: 4 }];
      });
      const saving = saveMailbox(form);
      await vi.waitFor(() => expect(lookupMock).toHaveBeenCalled());
      answer();
      expect(await saving).toEqual({ ok: true });
      expect(tenantDuringLookup).toBeUndefined();
      expect(locksDuringLookup).toBe(0);
    });
  });
});
