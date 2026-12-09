import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { dropUnknownToolParts } from "@/lib/ai/drop-unknown-tool-parts";

const known = new Set(["get_revenue_summary"]);

function assistant(parts: unknown[]): UIMessage {
  return { id: "a", role: "assistant", parts: parts as never };
}

const oldResult = {
  type: "tool-getRevenueSummary",
  toolCallId: "c1",
  state: "output-available",
  input: {},
  output: { total: 1 },
};

describe("dropUnknownToolParts", () => {
  it("removes the result of a tool that is gone and keeps the text", () => {
    const [out] = dropUnknownToolParts(
      [
        assistant([
          { type: "step-start" },
          oldResult,
          { type: "text", text: "Hi" },
        ]),
      ],
      known,
    );
    expect(out.parts.map((p) => p.type)).toEqual(["step-start", "text"]);
  });

  it("drops dynamic tool parts of unknown tools", () => {
    const dynamic = { type: "dynamic-tool", toolName: "old", toolCallId: "c" };
    const [out] = dropUnknownToolParts(
      [assistant([dynamic, { type: "text", text: "Hi" }])],
      known,
    );
    expect(out.parts).toEqual([{ type: "text", text: "Hi" }]);
  });

  it("drops a message that only held the removed result", () => {
    expect(
      dropUnknownToolParts(
        [assistant([{ type: "step-start" }, oldResult])],
        known,
      ),
    ).toEqual([]);
  });

  it("keeps parts of tools that are offered, and the same objects", () => {
    const msg = assistant([{ ...oldResult, type: "tool-get_revenue_summary" }]);
    const out = dropUnknownToolParts([msg], known);
    expect(out[0]).toBe(msg);
  });

  it("does not change its input", () => {
    const msg = assistant([oldResult, { type: "text", text: "Hi" }]);
    dropUnknownToolParts([msg], known);
    expect(msg.parts).toHaveLength(2);
  });
});
