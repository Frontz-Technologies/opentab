import "server-only";
import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import { assertPublicAddress } from "@/lib/net-safety";
import { buildEndpoint, isPrivateMailboxAllowed } from "./endpoint";
import { mapImapError } from "./errors";
import type { MailboxConnection, MailboxErrorCode } from "./types";

export interface ConnectTimeouts {
  connectTimeoutMs: number;
  socketTimeoutMs: number;
  /** Cap on the whole run: address check, connect, login and the work itself. */
  totalTimeoutMs?: number;
}

const DEFAULT_TOTAL_TIMEOUT_MS = 10 * 60_000;
const LOGOUT_WAIT_MS = 5_000;

// Untrusted server input: the literal cap covers 25 MB files plus base64
// overhead; the response cap sits above it as imapflow requires.
const MAX_LINE_BYTES = 1024 * 1024;
const MAX_LITERAL_BYTES = 64 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 96 * 1024 * 1024;

export type WithClientOutcome<T> =
  { kind: "ok"; value: T } | { kind: "error"; code: MailboxErrorCode };

/**
 * Resolves the host once and connects to that address so a later DNS answer
 * cannot swap in a private target; servername keeps SNI and cert checks.
 * Verification is never disabled; trust a private CA via NODE_EXTRA_CA_CERTS.
 */
async function openClient(
  conn: MailboxConnection,
  timeouts: ConnectTimeouts,
  expired: () => boolean,
  signal: AbortSignal,
  onClient: (client: ImapFlow) => void,
): Promise<
  { ok: true; client: ImapFlow } | { ok: false; code: MailboxErrorCode }
> {
  const allowPrivate = isPrivateMailboxAllowed();
  const endpoint = buildEndpoint(conn, { allowPrivate });
  if (!endpoint.ok) return { ok: false, code: endpoint.code };

  const hostName =
    conn.host.startsWith("[") && conn.host.endsWith("]")
      ? conn.host.slice(1, -1)
      : conn.host;
  let address: string;
  try {
    address = (
      await assertPublicAddress(hostName, {
        allowPrivate,
        lookupKey: conn.orgId,
        signal,
      })
    ).address;
  } catch (err) {
    return { ok: false, code: mapImapError(err) };
  }
  // The deadline may have passed while the name was being resolved.
  if (expired()) return { ok: false, code: "timeout" };

  const client = new ImapFlow({
    host: address,
    port: endpoint.port,
    secure: endpoint.secure,
    doSTARTTLS: endpoint.doSTARTTLS,
    ...(isIP(hostName) === 0 ? { servername: hostName } : {}),
    auth: { user: conn.username, pass: conn.password },
    logger: false,
    disableAutoIdle: true,
    disableCompression: true,
    connectionTimeout: timeouts.connectTimeoutMs,
    greetingTimeout: timeouts.connectTimeoutMs,
    socketTimeout: timeouts.socketTimeoutMs,
    maxLineLength: MAX_LINE_BYTES,
    maxLiteralSize: MAX_LITERAL_BYTES,
    maxResponseSize: MAX_RESPONSE_BYTES,
  });
  // Without a listener an emitted "error" event crashes the process.
  client.on("error", () => {});
  // Handed out before connecting, so the deadline can close a connect that
  // is still running. close() rejects a pending connect().
  onClient(client);
  try {
    await client.connect();
  } catch (err) {
    return { ok: false, code: mapImapError(err) };
  }
  return { ok: true, client };
}

/**
 * Opens one connection, runs fn, and always closes it. IMAP failures return a
 * code; other errors from fn map to a code too, so no server or library text
 * leaves here.
 */
export async function withMailboxClient<T>(
  conn: MailboxConnection,
  timeouts: ConnectTimeouts,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<WithClientOutcome<T>> {
  let client: ImapFlow | undefined;
  let connected = false;
  let expired = false;
  const stopLookup = new AbortController();
  // The socket timeout only catches silence; imapflow restarts it per byte.
  // This deadline starts first and closes the socket, stopping a server that
  // trickles bytes, never ends login, or a handler that never returns.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<WithClientOutcome<T>>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      stopLookup.abort();
      client?.close();
      resolve({ kind: "error", code: "timeout" });
    }, timeouts.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
  });
  // Never rejects, so a run that loses the race cannot become an unhandled
  // rejection.
  const run = (async (): Promise<WithClientOutcome<T>> => {
    try {
      const opened = await openClient(
        conn,
        timeouts,
        () => expired,
        stopLookup.signal,
        (c) => {
          client = c;
        },
      );
      if (!opened.ok) return { kind: "error", code: opened.code };
      connected = true;
      return { kind: "ok", value: await fn(opened.client) };
    } catch (err) {
      return { kind: "error", code: mapImapError(err) };
    }
  })();
  try {
    return await Promise.race([run, deadline]);
  } finally {
    clearTimeout(timer);
    if (client) {
      if (connected) await closeClient(client);
      else client.close();
    }
  }
}

/** Logs out politely, but never waits long on a server that has stalled. */
async function closeClient(client: ImapFlow): Promise<void> {
  let stall: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<void>((resolve) => {
    stall = setTimeout(resolve, LOGOUT_WAIT_MS);
  });
  try {
    await Promise.race([client.logout(), stalled]);
  } catch {
    // Fall through to a hard close.
  } finally {
    clearTimeout(stall);
    client.close();
  }
}
