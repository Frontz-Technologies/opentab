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

// AC-4, AC-5, AC-6: the password is encrypted at rest, kept only for an
// unchanged destination, and never appears in results or logs.

const { dbHolder, logCalls, lookupMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  logCalls: [] as unknown[][],
  lookupMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("@/lib/logging", () => {
  const record =
    (level: string) =>
    (...args: unknown[]) =>
      logCalls.push([level, ...args]);
  return {
    createLogger: () => ({
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      debug: record("debug"),
      time: () => () => {},
    }),
  };
});

import {
  getMailboxAccountView,
  deleteMailboxAccount,
  testMailboxConnection,
} from "@/lib/mailbox";
import { saveMailboxAccount } from "@/lib/mailbox";
import { saveMailbox } from "./helpers/mailbox-save";
import { decryptField } from "@/lib/security";
import { writeSyncState } from "@/lib/mailbox/sync-state";
import { orgScope } from "./helpers/org-scope";

const PASSWORD = 'p@ss "quoted" w0rd-ünï-9f3a';
const USER = "invoices.robot@acme-books.test";
const HOST = "imap.acme-books.test";
const KEY = "ab".repeat(32);

const base = {
  preset: "custom" as const,
  host: HOST,
  port: 993,
  security: "tls" as const,
  username: USER,
  password: PASSWORD,
  folder: "INBOX",
  enabled: true,
  maxAgeDays: 60,
};

describe("mailbox credentials", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  async function newOrg(): Promise<string> {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: `Org ${n}`, slug: `org-${n}` }))
      .returning();
    return org.id;
  }

  async function rawRow(orgId: string) {
    const [row] = await dbHolder.current
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    return row;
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
    process.env.ENCRYPTION_KEY = KEY;
    resetServer();
    logCalls.length = 0;
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("storage (AC-4)", () => {
    it("encrypts the password and decrypts back to it", async () => {
      const orgId = await newOrg();
      const result = await saveMailbox(dbHolder.current, orgId, base);
      expect(result.kind).toBe("ok");
      const row = await rawRow(orgId);
      expect(row.passwordEncrypted).not.toBe(PASSWORD);
      expect(row.passwordEncrypted).not.toContain(PASSWORD);
      expect(row.passwordEncrypted.split(":")).toHaveLength(3);
      expect(decryptField(row.passwordEncrypted)).toBe(PASSWORD);
    });

    it("keeps the stored password when blank and the destination is unchanged", async () => {
      const orgId = await newOrg();
      await saveMailbox(dbHolder.current, orgId, base);
      const before = (await rawRow(orgId)).passwordEncrypted;
      const result = await saveMailbox(dbHolder.current, orgId, {
        ...base,
        password: "",
        folder: "Invoices",
        maxAgeDays: 30,
      });
      expect(result.kind).toBe("ok");
      const row = await rawRow(orgId);
      expect(row.passwordEncrypted).toBe(before);
      expect(row.folder).toBe("Invoices");
      expect(row.maxAgeDays).toBe(30);
    });

    it.each([
      ["host", { host: "imap.other-provider.test" }],
      ["port", { port: 143, security: "starttls" as const }],
      ["security", { security: "starttls" as const, port: 143 }],
      ["user name", { username: "someone.else@acme-books.test" }],
    ])(
      "requires the password again when the %s changes (save)",
      async (_name, change) => {
        const orgId = await newOrg();
        await saveMailbox(dbHolder.current, orgId, base);
        const before = await rawRow(orgId);
        const result = await saveMailbox(dbHolder.current, orgId, {
          ...base,
          ...change,
          password: "",
        });
        expect(result).toEqual({ kind: "error", code: "password_required" });
        expect(await rawRow(orgId)).toEqual(before);
        expect(server.constructed).toHaveLength(0);
      },
    );

    it("requires a password for the first save", async () => {
      const orgId = await newOrg();
      expect(
        await saveMailbox(dbHolder.current, orgId, { ...base, password: "" }),
      ).toEqual({ kind: "error", code: "password_required" });
      expect(await rawRow(orgId)).toBeUndefined();
    });

    it("replaces the password and resets the cursor when the host changes", async () => {
      const orgId = await newOrg();
      const first = await saveMailbox(dbHolder.current, orgId, base);
      if (first.kind !== "ok") throw new Error("setup failed");
      await seedMailboxSync(dbHolder.current, orgId, {
        accountId: first.account.id,
        cursorJson: { folder: "INBOX", uidValidity: "1", lastUid: 9 },
      });
      const result = await saveMailbox(dbHolder.current, orgId, {
        ...base,
        host: "imap.other-provider.test",
        password: "new-password-1",
      });
      expect(result.kind).toBe("ok");
      expect(decryptField((await rawRow(orgId)).passwordEncrypted)).toBe(
        "new-password-1",
      );
      const sync = await dbHolder.current
        .select()
        .from(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, orgId));
      expect(sync).toHaveLength(0);
    });

    it.each([
      ["a bad host", { host: "https://imap.example.com/x" }],
      ["a port out of range", { port: 70000 }],
      ["a non-standard port", { port: 2525 }],
      ["a wrong security", { security: "none" as unknown as "tls" }],
      ["a huge max age", { maxAgeDays: 4000 }],
    ])("rejects %s without storing anything", async (_name, change) => {
      const orgId = await newOrg();
      const result = await saveMailbox(dbHolder.current, orgId, {
        ...base,
        ...change,
      });
      expect(result.kind).toBe("error");
      expect(await rawRow(orgId)).toBeUndefined();
    });

    it("deletes the account and its sync row, for that org only", async () => {
      const orgA = await newOrg();
      const orgB = await newOrg();
      const a = await saveMailbox(dbHolder.current, orgA, base);
      await saveMailbox(dbHolder.current, orgB, base);
      if (a.kind !== "ok") throw new Error("setup failed");
      await seedMailboxSync(dbHolder.current, orgA, {
        accountId: a.account.id,
      });
      expect(await deleteMailboxAccount(orgA, dbHolder.current)).toBe(true);
      expect(await deleteMailboxAccount(orgA, dbHolder.current)).toBe(false);
      expect(await rawRow(orgA)).toBeUndefined();
      expect(await rawRow(orgB)).toBeDefined();
      const sync = await dbHolder.current
        .select()
        .from(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, orgA));
      expect(sync).toHaveLength(0);
    });

    it("never shows one org's mailbox to another", async () => {
      const orgA = await newOrg();
      const orgB = await newOrg();
      await saveMailbox(dbHolder.current, orgA, base);
      expect(await getMailboxAccountView(orgB, dbHolder.current)).toBeNull();
      expect(
        await testMailboxConnection(
          orgB,
          { ...base, password: "" },
          orgScope(dbHolder.current, orgB),
        ),
      ).toEqual({ kind: "error", code: "password_required" });
    });
  });

  describe("test connection with a stored password", () => {
    it("uses the stored password when the destination is unchanged", async () => {
      const orgId = await newOrg();
      await saveMailbox(dbHolder.current, orgId, base);
      const result = await testMailboxConnection(
        orgId,
        {
          ...base,
          password: "",
        },
        orgScope(dbHolder.current, orgId),
      );
      expect(result.kind).toBe("ok");
      expect(server.constructed).toHaveLength(1);
      expect(server.constructed[0].auth).toEqual({
        user: USER,
        pass: PASSWORD,
      });
    });

    it.each([
      ["host", { host: "imap.other-provider.test" }],
      ["port", { port: 143, security: "starttls" as const }],
      ["security", { security: "starttls" as const, port: 143 }],
      ["user name", { username: "someone.else@acme-books.test" }],
    ])(
      "asks for the password when the %s changes and opens no connection",
      async (_name, change) => {
        const orgId = await newOrg();
        await saveMailbox(dbHolder.current, orgId, base);
        const result = await testMailboxConnection(
          orgId,
          {
            ...base,
            ...change,
            password: "",
          },
          orgScope(dbHolder.current, orgId),
        );
        expect(result).toEqual({ kind: "error", code: "password_required" });
        expect(server.constructed).toHaveLength(0);
      },
    );
  });

  describe("a saved error ends when the user fixes the login", () => {
    async function failedAccount() {
      const orgId = await newOrg();
      const saved = await saveMailbox(dbHolder.current, orgId, base);
      if (saved.kind !== "ok") throw new Error("setup failed");
      await writeSyncState(
        orgId,
        saved.account.id,
        {
          lastError: "auth_failed",
        },
        dbHolder.current,
      );
      return orgId;
    }
    const errorOf = async (orgId: string) =>
      (await getMailboxAccountView(orgId, dbHolder.current))?.sync?.lastError ??
      null;

    it("clears it when the password is corrected and saved", async () => {
      const orgId = await failedAccount();
      expect(await errorOf(orgId)).toBe("auth_failed");
      await saveMailbox(dbHolder.current, orgId, {
        ...base,
        password: "new-password",
      });
      expect(await errorOf(orgId)).toBeNull();
    });

    it("clears it when a test with the stored password works, not one with a typed password", async () => {
      const orgId = await failedAccount();
      await testMailboxConnection(
        orgId,
        { ...base, password: "typed" },
        orgScope(dbHolder.current, orgId),
      );
      expect(await errorOf(orgId)).toBe("auth_failed");
      vi.setSystemTime(Date.now() + 60_000);
      await testMailboxConnection(
        orgId,
        { ...base, password: "" },
        orgScope(dbHolder.current, orgId),
      );
      expect(await errorOf(orgId)).toBeNull();
    });

    it("keeps it when the test fails", async () => {
      const orgId = await failedAccount();
      server.connectError = Object.assign(new Error("no"), {
        authenticationFailed: true,
      });
      await testMailboxConnection(
        orgId,
        { ...base, password: "" },
        orgScope(dbHolder.current, orgId),
      );
      expect(await errorOf(orgId)).toBe("auth_failed");
    });
  });

  describe("outputs and logs (AC-5, AC-6)", () => {
    const secrets = [PASSWORD, USER, HOST];

    it("keeps the password and ciphertext out of every result", async () => {
      const orgId = await newOrg();
      const saved = await saveMailbox(dbHolder.current, orgId, base);
      const view = await getMailboxAccountView(orgId, dbHolder.current);
      const tested = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      const cipher = (await rawRow(orgId)).passwordEncrypted;
      for (const value of [saved, view, tested]) {
        const json = JSON.stringify(value);
        expect(json).not.toContain(PASSWORD);
        expect(json).not.toContain(cipher);
        expect(json).not.toContain("passwordEncrypted");
      }
      expect(view).toMatchObject({ hasPassword: true });
    });

    it("writes nothing sensitive to the logs or the console", async () => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map(
        (m) => vi.spyOn(console, m).mockImplementation(() => {}),
      );
      const orgId = await newOrg();
      await saveMailbox(dbHolder.current, orgId, base);

      await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );

      vi.setSystemTime(Date.now() + 60_000);
      server.connectError = Object.assign(new Error(`login ${USER} failed`), {
        authenticationFailed: true,
        responseText: `bad password ${PASSWORD} for ${USER}`,
      });
      const wrong = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(wrong).toEqual({ kind: "error", code: "auth_failed" });

      vi.setSystemTime(Date.now() + 120_000);
      server.connectError = Object.assign(new Error(`${HOST} refused`), {
        code: "ECONNREFUSED",
      });
      const refused = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(refused).toEqual({ kind: "error", code: "connect_failed" });
      vi.useRealTimers();

      const output = JSON.stringify([
        logCalls,
        ...spies.map((s) => s.mock.calls),
        wrong,
        refused,
      ]);
      for (const secret of secrets) expect(output).not.toContain(secret);
      expect(logCalls.length).toBeGreaterThan(0);
    });
  });
});

// The save holds a transaction lock, so it must run on the caller's connection
// and take the host check as given: the shared-pool default would release the
// lock at once.
describe("saveMailboxAccount signature", () => {
  it("requires the connection and the host check", () => {
    // @ts-expect-error db and hostCheck are required
    const noArgs = () => saveMailboxAccount("org", base);
    expect(noArgs).toBeTypeOf("function");
  });
});
