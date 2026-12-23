import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const seen = vi.hoisted(() => ({
  tenantOpen: undefined as boolean | undefined,
}));
vi.mock("@/lib/mailbox", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mailbox")>();
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    ...real,
    testMailboxConnection: vi.fn(async () => {
      seen.tenantOpen = currentTenant() !== undefined;
      return { kind: "ok", folders: [], truncated: false } as const;
    }),
  };
});

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { mailboxAccounts } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const PASSWORD = "p@ss-w0rd-secret";
const form = {
  preset: "custom",
  host: "imap.acme-books.test",
  port: 993,
  security: "tls",
  username: "robot@acme-books.test",
  password: PASSWORD,
  folder: "Invoices",
  enabled: true,
  maxAgeDays: 30,
};

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

describe("mailbox capabilities", () => {
  it("refuses unknown fields, and never echoes the password", async () => {
    const extra = await execute(
      "save_mailbox",
      { ...form, orgId: "x" },
      ctxFor(db),
    );
    expect(extra.ok).toBe(false);
    const saved = await execute("save_mailbox", form, ctxFor(db));
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(PASSWORD);
    const [row] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, ORG));
    expect(row.passwordEncrypted).not.toContain(PASSWORD);
    const bad = await execute(
      "save_mailbox",
      { ...form, host: "127.0.0.1", port: "99999", password: PASSWORD },
      ctxFor(db),
    );
    expect(JSON.stringify(bad)).not.toContain(PASSWORD);
  });

  it("takes a port as a number or a number string, nothing else", async () => {
    for (const port of [null, "", true]) {
      expect(
        (await execute("save_mailbox", { ...form, port }, ctxFor(db))).ok,
      ).toBe(false);
    }
    expect(
      (await execute("save_mailbox", { ...form, port: "993" }, ctxFor(db))).ok,
    ).toBe(true);
  });

  it("keeps the password-carrying capabilities off the agent and mcp", async () => {
    for (const name of ["save_mailbox", "test_mailbox_connection"] as const) {
      for (const channel of ["agent", "mcp"] as const) {
        const r = await execute(name, form, ctxFor(db, { channel }));
        expect(r.ok === false && r.error.code).toBe("unavailable");
      }
    }
  });

  it("tests the connection with no transaction open", async () => {
    const r = await execute(
      "test_mailbox_connection",
      {
        host: form.host,
        port: 993,
        security: "tls",
        username: "u",
        password: "",
      },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(seen.tenantOpen).toBe(false);
  });

  it("refuses a member for every mailbox capability", async () => {
    for (const name of [
      "save_mailbox",
      "test_mailbox_connection",
      "delete_mailbox",
      "read_mailbox_now",
      "reread_mailbox_folder",
      "set_mailbox_enabled",
    ] as const) {
      const r = await execute(name, form, ctxFor(db, { role: "member" }));
      expect(r.ok === false && r.error.code).toBe("forbidden");
    }
  });

  it("disconnect deletes the row and says so once", async () => {
    const first = await execute("delete_mailbox", {}, ctxFor(db));
    expect(first.ok && (first.data as { deleted: boolean }).deleted).toBe(true);
    const second = await execute("delete_mailbox", {}, ctxFor(db));
    expect(second.ok && (second.data as { deleted: boolean }).deleted).toBe(
      false,
    );
  });
});
