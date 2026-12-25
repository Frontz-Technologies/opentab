import net from "node:net";
import { afterEach } from "vitest";

/**
 * A unit test never reaches a real host: a connection to anything but this
 * machine is cut, and the test that opened it fails, also when the code under
 * test swallows the error. Mock the client or the fetch instead.
 */
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0)$/;
const blocked: string[] = [];
const connect = net.Socket.prototype.connect;

function hostOf(args: unknown[]): string | undefined {
  // net.connect passes its already normalised arguments as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === "object" && first !== null) {
    const { host, path } = first as { host?: string; path?: string };
    return path ? undefined : host;
  }
  return typeof first === "number" && typeof second === "string"
    ? second
    : undefined;
}

net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const host = hostOf(args);
  if (!host || LOCAL.test(host)) {
    return connect.apply(this, args as Parameters<typeof connect>);
  }
  blocked.push(host);
  process.nextTick(() =>
    this.destroy(new Error(`unit test: connection to ${host} blocked`)),
  );
  return this;
} as typeof connect;

afterEach(() => {
  const hosts = blocked.splice(0);
  if (hosts.length > 0) {
    throw new Error(
      `This test tried to reach ${[...new Set(hosts)].join(", ")}`,
    );
  }
});
