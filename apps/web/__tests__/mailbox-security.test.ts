import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetServer, server } from "./helpers/fake-imap";

// AC-9 to AC-13: the mail host is user input. The real address check runs;
// only DNS and the IMAP client are doubles.

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));

vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import { withMailboxClient } from "@/lib/mailbox/connect";

const TIMEOUTS = { connectTimeoutMs: 1000, socketTimeoutMs: 1000 };
const conn = (
  host: string,
  port = 993,
  security: "tls" | "starttls" = "tls",
) => ({
  orgId: "org-1",
  host,
  port,
  security,
  username: "u",
  password: "pw",
});

async function connect(
  host: string,
  port?: number,
  security?: "tls" | "starttls",
) {
  return withMailboxClient(conn(host, port, security), TIMEOUTS, async () => 1);
}

describe("mailbox network safety", () => {
  beforeEach(() => {
    resetServer();
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("default mode (AC-9, AC-11)", () => {
    it.each([
      "127.0.0.1",
      "10.0.0.5",
      "192.168.1.1",
      "169.254.169.254",
      "[::1]",
      "::1",
      "fd00:ec2::254",
      "::ffff:10.0.0.1",
      "2130706433",
    ])("rejects the literal %s before any client exists", async (host) => {
      expect(await connect(host)).toEqual({
        kind: "error",
        code: "unsafe_host",
      });
      expect(server.constructed).toHaveLength(0);
    });

    it("rejects a name when any DNS answer is private", async () => {
      lookupMock.mockResolvedValue([
        { address: "93.184.216.34", family: 4 },
        { address: "10.1.2.3", family: 4 },
      ]);
      expect(await connect("mail.example.test")).toEqual({
        kind: "error",
        code: "unsafe_host",
      });
      expect(server.constructed).toHaveLength(0);
    });

    it.each([
      ["no DNS answer", []],
      [
        "a blocked name that answers 0.0.0.0",
        [{ address: "0.0.0.0", family: 4 }],
      ],
    ])(
      "calls a name with %s unreachable, not private",
      async (_name, answers) => {
        lookupMock.mockResolvedValue(answers);
        expect(await connect("nowhere.example.test")).toEqual({
          kind: "error",
          code: "connect_failed",
        });
        expect(server.constructed).toHaveLength(0);
      },
    );

    it("accepts a public name", async () => {
      expect((await connect("mail.example.test")).kind).toBe("ok");
    });

    it.each([
      [143, "tls"],
      [993, "starttls"],
      [1143, "starttls"],
      [25, "tls"],
      [0, "tls"],
    ] as const)(
      "rejects port %i with %s without a lookup",
      async (port, sec) => {
        expect(await connect("mail.example.test", port, sec)).toEqual({
          kind: "error",
          code: "invalid_port",
        });
        expect(lookupMock).not.toHaveBeenCalled();
        expect(server.constructed).toHaveLength(0);
      },
    );
  });

  describe("private opt-in (AC-10)", () => {
    beforeEach(() => {
      vi.stubEnv("ALLOW_PRIVATE_MAILBOX_HOSTS", "true");
    });

    it.each(["127.0.0.1", "10.0.0.5", "192.168.1.1", "[::1]", "fd12::5"])(
      "accepts %s",
      async (host) => {
        expect((await connect(host, 1143, "starttls")).kind).toBe("ok");
      },
    );

    it.each([
      "169.254.169.254",
      "fe80::1",
      "fd00:ec2::254",
      "100.64.0.1",
      "224.0.0.1",
    ])("still rejects %s", async (host) => {
      expect(await connect(host, 1143, "starttls")).toEqual({
        kind: "error",
        code: "unsafe_host",
      });
      expect(server.constructed).toHaveLength(0);
    });

    it("still rejects a name that resolves to a metadata address", async () => {
      lookupMock.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
      expect((await connect("sneaky.example.test")).kind).toBe("error");
    });
  });

  it("is switched on only by the environment, never by input", async () => {
    const hostile = {
      ...conn("127.0.0.1"),
      allowPrivate: true,
      ALLOW_PRIVATE_MAILBOX_HOSTS: "true",
    };
    const result = await withMailboxClient(hostile, TIMEOUTS, async () => 1);
    expect(result).toEqual({ kind: "error", code: "unsafe_host" });
  });

  describe("pinning (AC-12)", () => {
    it("connects to the first answer with the original name for SNI, asking DNS once", async () => {
      lookupMock
        .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
        .mockResolvedValue([{ address: "10.0.0.9", family: 4 }]);
      expect((await connect("mail.example.test")).kind).toBe("ok");
      expect(lookupMock).toHaveBeenCalledTimes(1);
      expect(server.constructed[0]).toMatchObject({
        host: "93.184.216.34",
        servername: "mail.example.test",
      });
    });

    it("sets no servername for an IP literal", async () => {
      expect((await connect("93.184.216.34")).kind).toBe("ok");
      expect(server.constructed[0].host).toBe("93.184.216.34");
      expect(server.constructed[0]).not.toHaveProperty("servername");
    });

    it("strips the brackets of an IPv6 literal", async () => {
      await connect("[2606:2800:220:1:248:1893:25c8:1946]");
      expect(server.constructed[0].host).toBe(
        "2606:2800:220:1:248:1893:25c8:1946",
      );
    });
  });

  describe("TLS and client options (AC-13, AC-6)", () => {
    it("uses implicit TLS for tls", async () => {
      await connect("mail.example.test", 993, "tls");
      expect(server.constructed[0]).toMatchObject({
        port: 993,
        secure: true,
        doSTARTTLS: false,
      });
    });

    it("requires the STARTTLS upgrade for starttls", async () => {
      await connect("mail.example.test", 143, "starttls");
      expect(server.constructed[0]).toMatchObject({
        port: 143,
        secure: false,
        doSTARTTLS: true,
      });
    });

    it("never disables certificate checks and fixes the safe options", async () => {
      await connect("mail.example.test");
      const options = server.constructed[0];
      expect(options).not.toHaveProperty("tls");
      expect(JSON.stringify(options)).not.toContain("rejectUnauthorized");
      expect(options).toMatchObject({
        logger: false,
        disableAutoIdle: true,
        disableCompression: true,
        connectionTimeout: 1000,
        greetingTimeout: 1000,
        socketTimeout: 1000,
      });
      expect(options).not.toHaveProperty("proxy");
      expect(options).not.toHaveProperty("emitLogs");
      expect(options).not.toHaveProperty("logRaw");
    });
  });
});
