import { describe, expect, it } from "vitest";
import { startIngestSink } from "./ingest-sink";

const ENVELOPE = '{"sdk":1}\n{"type":"log"}\n{"items":[1]}\n';

describe("ingest sink", () => {
  it("records envelope items and answers", async () => {
    const sink = await startIngestSink();
    const res = await fetch(`${sink.url}/api/1/envelope/`, {
      method: "POST",
      body: ENVELOPE,
    });
    expect(res.status).toBe(200);
    expect(sink.items()).toEqual([
      { header: { type: "log" }, payload: { items: [1] } },
    ]);
    await sink.close();
  });

  it("never answers with hang", async () => {
    const sink = await startIngestSink({ hang: true });
    const result = await Promise.race([
      fetch(`${sink.url}/`, { method: "POST", body: ENVELOPE }).then(
        () => "answered",
        () => "closed",
      ),
      new Promise((r) => setTimeout(() => r("silent"), 300)),
    ]);
    expect(result).toBe("silent");
    expect(sink.items()).toHaveLength(1);
    await sink.close();
  });
});
