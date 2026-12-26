import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = fs.readFileSync(
  path.resolve(__dirname, "../../worker.ts"),
  "utf8",
);

describe("worker job definitions", () => {
  it("builds every Worker from defineOrgJob or defineSystemJob", () => {
    const offenders: string[] = [];
    let count = 0;
    for (const match of source.matchAll(/new Worker\(/g)) {
      count += 1;
      const after = source.slice(match.index + match[0].length);
      if (!/^\s*QUEUE\.[A-Z_]+,\s*define(Org|System)Job\(/.test(after)) {
        offenders.push(after.slice(0, 80));
      }
    }
    expect(count).toBeGreaterThanOrEqual(13);
    expect(offenders).toEqual([]);
  });

  it("names the queue of its worker in every defined job", () => {
    const re =
      /new Worker\(\s*(QUEUE\.[A-Z_]+),\s*define(?:Org|System)Job\(\s*(QUEUE\.[A-Z_]+)/g;
    const matches = [...source.matchAll(re)];
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.filter((m) => m[1] !== m[2])).toEqual([]);
  });

  it("runs the send-document queue with the checked payload", () => {
    expect(source).toMatch(
      /new Worker\(\s*QUEUE\.SEND_DOCUMENT,\s*defineOrgJob\(\s*QUEUE\.SEND_DOCUMENT,\s*sendDocumentPayloadSchema,\s*processSendDocument,/,
    );
  });
});
