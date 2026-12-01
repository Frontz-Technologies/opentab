import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The local e2e app port must not clash with the dev stack, `pnpm dev` or
// `pnpm qa`. Everything is read as text: no app or config imports.
const root = path.resolve(__dirname, "../../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const e2ePort = Number(
  /const LOCAL_E2E_PORT = (\d+);/.exec(read("playwright.config.ts"))?.[1],
);

// Host ports published by docker-compose.dev.yml, with their service name.
function composeHostPorts(): Array<{ service: string; port: number }> {
  const found: Array<{ service: string; port: number }> = [];
  let service = "";
  for (const line of read("docker/docker-compose.dev.yml").split(/\r?\n/)) {
    const svc = /^ {2}([\w-]+):\s*$/.exec(line);
    if (svc) service = svc[1];
    const port = /^\s*-\s*"(\d+):\d+"/.exec(line);
    if (port) found.push({ service, port: Number(port[1]) });
  }
  return found;
}

describe("local e2e port", () => {
  it("is read from playwright.config.ts", () => {
    expect(e2ePort).toBeGreaterThan(0);
  });

  it("is not 3000, the pnpm dev port", () => {
    expect(e2ePort, "e2e port clashes with pnpm dev").not.toBe(3000);
  });

  it("is outside the pnpm qa port range", () => {
    const m = /for \(let p = (\d+); p < (\d+); p\+\+\)/.exec(
      read("scripts/qa.mjs"),
    );
    expect(m, "qa port loop not found in scripts/qa.mjs").not.toBeNull();
    const [low, high] = [Number(m![1]), Number(m![2])];
    expect(
      e2ePort >= low && e2ePort < high,
      `e2e port ${e2ePort} is inside the pnpm qa range ${low}-${high - 1}`,
    ).toBe(false);
  });

  it("is not published by any docker-compose.dev.yml service", () => {
    const ports = composeHostPorts();
    expect(ports.length).toBeGreaterThan(0);
    for (const { service, port } of ports) {
      expect(
        port,
        `e2e port ${e2ePort} clashes with the "${service}" service in docker-compose.dev.yml`,
      ).not.toBe(e2ePort);
    }
  });
});
