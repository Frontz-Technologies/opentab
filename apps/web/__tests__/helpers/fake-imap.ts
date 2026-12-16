import { Readable } from "node:stream";

// A stand-in for imapflow's ImapFlow. It models only what the mailbox module
// uses, and it throws on every other method, so a poll that tried to flag,
// move, delete or append would fail the test. It also throws when any command
// runs while a fetch loop is open, as the real client forbids.

export interface FakeMessage {
  uid: number;
  messageId?: string;
  internalDate: Date;
  bodyStructure?: unknown;
  parts?: Record<string, Buffer>;
}

export interface FakeServer {
  constructed: Record<string, unknown>[];
  calls: string[];
  connectError: unknown;
  lockError: unknown;
  fetchError: unknown;
  searchFails: boolean;
  /** Downloads find the connection gone, as after a dropped socket. */
  dropOnDownload: boolean;
  logoutHangs: boolean;
  folders: {
    path: string;
    specialUse?: string;
    status?: { messages?: number };
  }[];
  mailbox: { uidValidity: bigint; uidNext: number; exists: number };
  messages: FakeMessage[];
  lockOptions: unknown[];
  searchQueries: Record<string, unknown>[];
  fetchRanges: string[];
  downloads: { uid: string; part: string; options: unknown }[];
  loggedOut: number;
  closed: number;
  locksReleased: number;
}

export const server: FakeServer = {
  constructed: [],
  calls: [],
  connectError: null,
  lockError: null,
  fetchError: null,
  searchFails: false,
  dropOnDownload: false,
  logoutHangs: false,
  folders: [],
  mailbox: { uidValidity: BigInt(1), uidNext: 1, exists: 0 },
  messages: [],
  lockOptions: [],
  searchQueries: [],
  fetchRanges: [],
  downloads: [],
  loggedOut: 0,
  closed: 0,
  locksReleased: 0,
};

export function resetServer(): void {
  server.constructed = [];
  server.calls = [];
  server.connectError = null;
  server.lockError = null;
  server.fetchError = null;
  server.searchFails = false;
  server.dropOnDownload = false;
  server.logoutHangs = false;
  server.folders = [{ path: "INBOX", status: { messages: 3 } }];
  server.mailbox = { uidValidity: BigInt(1), uidNext: 1, exists: 0 };
  server.messages = [];
  server.lockOptions = [];
  server.searchQueries = [];
  server.fetchRanges = [];
  server.downloads = [];
  server.loggedOut = 0;
  server.closed = 0;
  server.locksReleased = 0;
}

/** Sets the folder contents and keeps `uidNext` consistent. */
export function setMessages(
  messages: FakeMessage[],
  uidValidity = BigInt(1),
): void {
  server.messages = messages;
  const max = messages.reduce((m, x) => Math.max(m, x.uid), 0);
  server.mailbox = {
    uidValidity,
    uidNext: max + 1,
    exists: messages.length,
  };
}

const ALLOWED = new Set([
  "on",
  "connect",
  "list",
  "getMailboxLock",
  "fetch",
  "download",
  "search",
  "logout",
  "close",
  "mailbox",
]);

class Fake {
  mailbox: false | FakeServer["mailbox"] = false;
  usable = true;
  private busy = false;

  constructor(options: Record<string, unknown>) {
    server.constructed.push(options);
  }

  private touch(name: string): void {
    server.calls.push(name);
    if (this.busy) throw new Error(`command during fetch loop: ${name}`);
  }

  on(): this {
    return this;
  }

  async connect(): Promise<void> {
    this.touch("connect");
    if (server.connectError) throw server.connectError;
  }

  async list() {
    this.touch("list");
    return server.folders.map((f) => ({ ...f, flags: new Set<string>() }));
  }

  async getMailboxLock(_path: string, options: unknown) {
    this.touch("getMailboxLock");
    server.lockOptions.push(options);
    if (server.lockError) throw server.lockError;
    this.mailbox = { ...server.mailbox };
    return {
      release: () => {
        server.locksReleased++;
      },
    };
  }

  async search(query: Record<string, unknown>) {
    this.touch("search");
    server.searchQueries.push(query);
    if (server.searchFails) return false;
    const sorted = [...server.messages].sort((a, b) => a.uid - b.uid);
    if (query.since instanceof Date) {
      const since = query.since;
      // An optional `a:b` UID range narrows the date search.
      const [from, to] =
        typeof query.uid === "string"
          ? query.uid.split(":").map((p) => (p === "*" ? Infinity : Number(p)))
          : [0, Infinity];
      return sorted
        .filter((m) => m.internalDate >= since && m.uid >= from && m.uid <= to)
        .map((m) => m.uid);
    }
    if (typeof query.uid === "string") {
      const from = Number.parseInt(query.uid, 10);
      const uids = sorted.map((m) => m.uid).filter((uid) => uid >= from);
      // `N:*` always includes the last message, even when below N.
      const last = sorted.at(-1)?.uid;
      if (last !== undefined && !uids.includes(last)) uids.push(last);
      return uids;
    }
    return [];
  }

  async *fetch(range: string) {
    this.touch("fetch");
    server.fetchRanges.push(range);
    if (server.fetchError) throw server.fetchError;
    const wanted = new Set(range.split(",").map(Number));
    this.busy = true;
    try {
      for (const m of server.messages) {
        if (!wanted.has(m.uid)) continue;
        yield {
          seq: m.uid,
          uid: m.uid,
          internalDate: m.internalDate,
          envelope: m.messageId ? { messageId: m.messageId } : {},
          bodyStructure: m.bodyStructure,
        };
      }
    } finally {
      this.busy = false;
    }
  }

  async download(uid: string, part: string, options: { maxBytes?: number }) {
    this.touch("download");
    server.downloads.push({ uid, part, options });
    if (server.dropOnDownload) {
      // Like imapflow after a closed socket: no mailbox, an empty answer.
      this.mailbox = false;
      this.usable = false;
      return {};
    }
    const msg = server.messages.find((m) => String(m.uid) === uid);
    const buf = msg?.parts?.[part];
    if (!buf) return {};
    // Like imapflow, bytes past maxBytes are dropped without an error.
    const cut = options.maxBytes ? buf.subarray(0, options.maxBytes) : buf;
    return { meta: {}, content: Readable.from([cut]) };
  }

  async logout(): Promise<void> {
    this.touch("logout");
    server.loggedOut++;
    if (server.logoutHangs) await new Promise<void>(() => {});
  }

  close(): void {
    this.touch("close");
    server.closed++;
  }
}

export class FakeImapFlow {
  constructor(options: Record<string, unknown>) {
    const inner = new Fake(options);
    return new Proxy(inner, {
      get(target, prop, receiver) {
        if (typeof prop === "symbol" || prop === "then") {
          return Reflect.get(target, prop, receiver);
        }
        if (!ALLOWED.has(prop) && !(prop in target)) {
          return () => {
            throw new Error(`method not on the allow-list: ${prop}`);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as FakeImapFlow;
  }
}
