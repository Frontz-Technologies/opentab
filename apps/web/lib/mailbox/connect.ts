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
  /** Cap on the whole session after connecting. */
  totalTimeoutMs?: number;
}

const DEFAULT_TOTAL_TIMEOUT_MS = 10 * 60_000;
const LOGOUT_WAIT_MS = 5_000;

export type WithClientOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "error"; code: MailboxErrorCode };

/**
 * Resolves the host once, checks every answer, and connects to that address
 * (not the name) so a second DNS answer cannot swap in a private target.
 * `servername` keeps SNI and the certificate name check on the original name.
 * Certificate verification is never turned off; a server with a private CA
 * is trusted by the operator through `NODE_EXTRA_CA_CERTS`.
 */
async function openClient(
  conn: MailboxConnection,
  timeouts: ConnectTimeouts,
): Promise<
  | { ok: true; client: ImapFlow }
  | { ok: false; code: MailboxErrorCode; client?: ImapFlow }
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
    address = (await assertPublicAddress(hostName, { allowPrivate })).address;
  } catch (err) {
    return { ok: false, code: mapImapError(err) };
  }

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
  });
  // Without a listener an emitted "error" event crashes the process.
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (err) {
    return { ok: false, code: mapImapError(err), client };
  }
  return { ok: true, client };
}

/**
 * Opens one connection, runs `fn`, and always closes it. IMAP failures come
 * back as a code; errors thrown by `fn` that are not IMAP failures also map to
 * a code, so nothing from the server or the library leaves this function.
 */
export async function withMailboxClient<T>(
  conn: MailboxConnection,
  timeouts: ConnectTimeouts,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<WithClientOutcome<T>> {
  const opened = await openClient(conn, timeouts);
  if (!opened.ok) {
    opened.client?.close();
    return { kind: "error", code: opened.code };
  }
  const { client } = opened;
  // The socket timeout only catches silence. A server that sends a byte now
  // and then, or a handler that never returns, is stopped by this deadline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<WithClientOutcome<T>>((resolve) => {
    timer = setTimeout(() => {
      client.close();
      resolve({ kind: "error", code: "timeout" });
    }, timeouts.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);
  });
  const run = Promise.resolve(client)
    .then(fn)
    .then(
      (value): WithClientOutcome<T> => ({ kind: "ok", value }),
      (err): WithClientOutcome<T> => ({
        kind: "error",
        code: mapImapError(err),
      }),
    );
  try {
    return await Promise.race([run, deadline]);
  } finally {
    clearTimeout(timer);
    await closeClient(client);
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
