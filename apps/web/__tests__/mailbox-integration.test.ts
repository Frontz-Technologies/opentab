import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { ImapFlow } from "imapflow";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, mailboxAccounts } from "@opentab/db/schema";

// AC-14 (flags), AC-20: the mailbox module against a real IMAP server.
//
// Skipped unless MAILBOX_IT_HOST is set. Setup (Dovecot, throwaway
// certificate, no real accounts) is in `__tests__/integration/dovecot/README.txt`.
//
//   MAILBOX_IT_HOST=127.0.0.1 MAILBOX_IT_TLS_PORT=1993 MAILBOX_IT_STARTTLS_PORT=1143 \
//   MAILBOX_IT_USER=robot MAILBOX_IT_PASSWORD=it-password \
//   NODE_EXTRA_CA_CERTS=/abs/path/to/cert.pem \
//   pnpm --filter @opentab/web exec vitest run __tests__/mailbox-integration.test.ts

const HOST = process.env.MAILBOX_IT_HOST ?? "";
const TLS_PORT = Number(process.env.MAILBOX_IT_TLS_PORT ?? 993);
const STARTTLS_PORT = Number(process.env.MAILBOX_IT_STARTTLS_PORT ?? 143);
const USER = process.env.MAILBOX_IT_USER ?? "";
const PASSWORD = process.env.MAILBOX_IT_PASSWORD ?? "";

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

import {
  saveMailboxAccount,
  testMailboxConnection,
  pollMailbox,
} from "@/lib/mailbox";

function raw(id: string): string {
  return [
    "From: sender@example.test",
    "To: robot@example.test",
    `Subject: Invoice ${id}`,
    `Message-ID: <${id}@it.test>`,
    `Date: ${new Date().toUTCString()}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "hello",
    "",
  ].join("\r\n");
}

describe.skipIf(!HOST)("mailbox against a real IMAP server", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  let folder: string;

  const input = (over: Record<string, unknown> = {}) => ({
    preset: "self-hosted" as const,
    host: HOST,
    port: TLS_PORT,
    security: "tls" as const,
    username: USER,
    password: PASSWORD,
    folder,
    enabled: true,
    maxAgeDays: 7,
    ...over,
  });

  async function admin<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({
      host: HOST,
      port: TLS_PORT,
      secure: true,
      auth: { user: USER, pass: PASSWORD },
      logger: false,
    });
    client.on("error", () => {});
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.logout();
    }
  }

  async function newOrg(): Promise<string> {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values({ name: `IT ${n}`, slug: `it-${n}` })
      .returning();
    return org.id;
  }

  async function poll(orgId: string) {
    const seen: string[] = [];
    const outcome = await pollMailbox(orgId, async (m) => {
      seen.push(m.messageId ?? "");
    });
    return { seen, outcome };
  }

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_MAILBOX_HOSTS = "true";
    process.env.ENCRYPTION_KEY = "ef".repeat(32);
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    folder = `it-${Date.now()}`;
    await admin((c) => c.mailboxCreate(folder));
  });

  afterAll(async () => {
    if (HOST) await admin((c) => c.mailboxDelete(folder)).catch(() => {});
    await teardown?.();
  });

  it("lists the folders over implicit TLS and over STARTTLS", async () => {
    const orgA = await newOrg();
    const tls = await testMailboxConnection(orgA, input());
    expect(tls.kind).toBe("ok");
    if (tls.kind === "ok") {
      expect(tls.folders.map((f) => f.path)).toContain("INBOX");
      expect(tls.folders.map((f) => f.path)).toContain(folder);
    }
    const orgB = await newOrg();
    const starttls = await testMailboxConnection(
      orgB,
      input({ port: STARTTLS_PORT, security: "starttls" }),
    );
    expect(starttls.kind).toBe("ok");
  });

  it("reports a wrong password as auth_failed", async () => {
    const orgId = await newOrg();
    expect(
      await testMailboxConnection(orgId, input({ password: "wrong-" + n })),
    ).toEqual({ kind: "error", code: "auth_failed" });
  });

  it("hands a new message over once, leaves its flags alone, and re-reads a recreated folder", async () => {
    const orgId = await newOrg();
    expect((await saveMailboxAccount(orgId, input())).kind).toBe("ok");

    const first = await poll(orgId);
    expect(first).toMatchObject({ seen: [], outcome: { kind: "ok" } });

    await admin((c) => c.append(folder, raw("one"), [], new Date()));
    expect((await poll(orgId)).seen).toEqual(["<one@it.test>"]);
    expect((await poll(orgId)).seen).toEqual([]);

    const flags = await admin(async (c) => {
      const lock = await c.getMailboxLock(folder, { readOnly: true });
      try {
        const out: string[] = [];
        for await (const m of c.fetch("1:*", { flags: true })) {
          out.push(...(m.flags ?? []));
        }
        return out;
      } finally {
        lock.release();
      }
    });
    expect(flags).not.toContain("\\Seen");

    // A recreated folder gets a new UIDVALIDITY, which has second resolution on
    // the server's own clock: recreate it until the value has changed.
    const validity = async (c: ImapFlow) =>
      (await c.status(folder, { uidValidity: true })) || undefined;
    const before = await admin(validity);
    expect(before?.uidValidity).toBeDefined();
    await vi.waitFor(
      async () => {
        const after = await admin(async (c) => {
          await c.mailboxDelete(folder);
          await c.mailboxCreate(folder);
          return validity(c);
        });
        expect(after?.uidValidity).toBeDefined();
        expect(after?.uidValidity).not.toBe(before?.uidValidity);
      },
      { timeout: 10_000, interval: 250 },
    );
    await admin((c) => c.append(folder, raw("two"), [], new Date()));
    expect((await poll(orgId)).seen).toEqual(["<two@it.test>"]);

    const [row] = await dbHolder.current
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    expect(row.passwordEncrypted).not.toContain(PASSWORD);
  }, 30_000);
});
