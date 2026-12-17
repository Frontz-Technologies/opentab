import net from "node:net";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// The total time limit covers the connection, the login and the work. The real
// imapflow client talks to a small local server in this file; only the
// transport is made plain (the time limit does not depend on TLS).

vi.mock("imapflow", async (importOriginal) => {
  const { ImapFlow } = await importOriginal<typeof import("imapflow")>();
  return {
    ImapFlow: class extends ImapFlow {
      constructor(opts: ConstructorParameters<typeof ImapFlow>[0]) {
        super({ ...opts, secure: false, doSTARTTLS: false });
      }
    },
  };
});

import { withMailboxClient } from "@/lib/mailbox/connect";

const TOTAL_MS = 800;
const TIMEOUTS = {
  connectTimeoutMs: 5_000,
  socketTimeoutMs: 5_000,
  totalTimeoutMs: TOTAL_MS,
};
const GREETING = "* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] ready\r\n";
// Slack for a slow machine; the old code ran for minutes, not seconds.
const LIMIT_MS = TOTAL_MS + 1_500;

type Script = (socket: net.Socket) => void;

let servers: net.Server[] = [];
let sockets: net.Socket[] = [];
let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

async function listen(script: Script): Promise<number> {
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    // Read (and drop) input, so the server sees the client hang up.
    socket.resume();
    script(socket);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as net.AddressInfo).port;
}

function run(port: number) {
  const started = Date.now();
  return withMailboxClient(
    {
      host: "127.0.0.1",
      port,
      security: "starttls",
      username: "u",
      password: "pw",
    },
    TIMEOUTS,
    async () => 1,
  ).then((outcome) => ({ outcome, ms: Date.now() - started }));
}

async function allSocketsClosed() {
  try {
    await vi.waitFor(
      () => {
        if (sockets.some((s) => !s.destroyed)) throw new Error("open sockets");
      },
      { timeout: 2_000, interval: 25 },
    );
    return true;
  } catch {
    return false;
  }
}

/** Answers the login, then never answers a command and never stops talking. */
const loginThenEndlessLines: Script = (socket) => {
  socket.write(GREETING);
  let authTag: string | null = null;
  let flood: ReturnType<typeof setInterval> | undefined;
  socket.on("close", () => clearInterval(flood));
  socket.on("data", (chunk) => {
    for (const line of chunk.toString().split("\r\n").filter(Boolean)) {
      const [tag, verb] = line.split(" ");
      if (authTag) {
        socket.write(`${authTag} OK logged in\r\n`);
        authTag = null;
        flood = setInterval(() => socket.write("* OK still here\r\n"), 5);
      } else if (verb?.toUpperCase() === "AUTHENTICATE") {
        authTag = tag;
        socket.write("+ \r\n");
      } else if (verb?.toUpperCase() === "LOGIN") {
        socket.write(`${tag} OK logged in\r\n`);
        flood = setInterval(() => socket.write("* OK still here\r\n"), 5);
      }
    }
  });
};

/** Greets, then sends one byte every 30 ms and answers nothing. */
const greetingThenOneByteAtATime: Script = (socket) => {
  socket.write(GREETING);
  let i = 0;
  const filler = "* OK\r\n";
  const drip = setInterval(() => socket.write(filler[i++ % filler.length]), 30);
  socket.on("close", () => clearInterval(drip));
};

describe("mailbox time limit covers the connection", () => {
  beforeEach(() => {
    vi.stubEnv("ALLOW_PRIVATE_MAILBOX_HOSTS", "true");
    servers = [];
    sockets = [];
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    sockets.forEach((s) => s.destroy());
    await Promise.all(
      servers.map((s) => new Promise((r) => s.close(() => r(null)))),
    );
    // Give a late rejection a turn to surface.
    // eslint-disable-next-line no-restricted-syntax -- proves nothing happens: a late rejection must not surface, so there is no event to await
    await new Promise((r) => setTimeout(r, 100));
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
  });

  it("stops a server that greets and then sends one byte at a time", async () => {
    const port = await listen(greetingThenOneByteAtATime);
    const { outcome, ms } = await run(port);
    expect(outcome).toEqual({ kind: "error", code: "timeout" });
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(await allSocketsClosed()).toBe(true);
  });

  it("stops a server that accepts the login and then sends lines without end", async () => {
    const port = await listen(loginThenEndlessLines);
    const { outcome, ms } = await run(port);
    expect(outcome).toEqual({ kind: "error", code: "timeout" });
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(await allSocketsClosed()).toBe(true);
  });

  it("stops a server that greets and then says nothing", async () => {
    const port = await listen((socket) => socket.write(GREETING));
    const { outcome, ms } = await run(port);
    expect(outcome).toEqual({ kind: "error", code: "timeout" });
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(await allSocketsClosed()).toBe(true);
  });

  it("returns at once when the server closes in the middle", async () => {
    const port = await listen((socket) => {
      socket.write(GREETING);
      setTimeout(() => socket.destroy(), 50);
    });
    const { outcome, ms } = await run(port);
    expect(outcome.kind).toBe("error");
    expect(ms).toBeLessThan(TOTAL_MS);
    expect(await allSocketsClosed()).toBe(true);
  });
});
