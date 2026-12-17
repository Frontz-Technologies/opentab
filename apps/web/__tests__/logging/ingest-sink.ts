// Local stand-in for an error-tracker ingest endpoint, for manual checks of
// remote log forwarding. It listens on localhost only and records every
// envelope item it receives.
//
//   pnpm exec tsx __tests__/logging/ingest-sink.ts --port 8999 --out items.jsonl
//   SENTRY_DSN=http://public@127.0.0.1:8999/1 LOG_FORWARD_LEVEL=info pnpm dev
//
// `--hang` accepts every request and never answers, to test bounded shutdown.
import { createServer, type Server } from "node:http";
import { appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

type Item = { header: unknown; payload: unknown };

/** Envelope: a header line, then pairs of item-header and payload lines. */
export function parseEnvelope(text: string): Item[] {
  const lines = text.split("\n").filter(Boolean);
  const items: Item[] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    const parse = (line: string) => {
      try {
        return JSON.parse(line) as unknown;
      } catch {
        return line;
      }
    };
    items.push({ header: parse(lines[i]), payload: parse(lines[i + 1]) });
  }
  return items;
}

export async function startIngestSink(
  options: { port?: number; hang?: boolean; out?: string } = {},
): Promise<{
  url: string;
  items: () => Item[];
  close(): Promise<void>;
}> {
  const items: Item[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let body = Buffer.concat(chunks);
      if (req.headers["content-encoding"] === "gzip") body = gunzipSync(body);
      for (const item of parseEnvelope(body.toString("utf8"))) {
        items.push(item);
        const line = JSON.stringify(item);
        if (options.out) appendFileSync(options.out, line + "\n");
        else console.log(line);
      }
      if (!options.hang) res.end("{}");
    });
  });
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, "127.0.0.1", resolve),
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    items: () => items,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

if (process.argv[1]?.endsWith("ingest-sink.ts")) {
  const args = process.argv.slice(2);
  const value = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  void startIngestSink({
    port: Number(value("--port") ?? 8999),
    out: value("--out"),
    hang: args.includes("--hang"),
  }).then((sink) => console.error(`ingest sink on ${sink.url}`));
}
