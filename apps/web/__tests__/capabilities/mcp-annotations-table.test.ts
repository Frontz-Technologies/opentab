import { describe, it, expect } from "vitest";
import { hintsOf } from "@/lib/capabilities/tools/hints";
import type { ToolName } from "@/lib/capabilities/tools/catalogue";
import type { Capability, Risk } from "@/lib/capabilities";

const caps = (...risks: Risk[]) =>
  risks.map((risk) => ({ risk }) as unknown as Capability);

type Expected = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};
const hint = (
  readOnlyHint: boolean,
  destructiveHint: boolean,
  idempotentHint: boolean,
): Expected => ({
  readOnlyHint,
  destructiveHint,
  idempotentHint,
  openWorldHint: false,
});

const rows: [ToolName, Risk[], Expected][] = [
  ["describe", [], hint(true, false, true)],
  ["search", ["R0"], hint(true, false, true)],
  ["get", ["R0"], hint(true, false, true)],
  ["report", ["R0", "R0"], hint(true, false, true)],
  ["create", ["R1"], hint(false, false, false)],
  ["create", ["R2"], hint(false, true, false)],
  ["create", ["R1", "R2"], hint(false, true, false)],
  ["update", ["R1"], hint(false, true, true)],
  ["update", ["R2"], hint(false, true, true)],
  ["delete", ["R2"], hint(false, true, true)],
  ["act", ["R1"], hint(false, false, false)],
  ["act", ["R2"], hint(false, true, false)],
  ["act", ["R1", "R2"], hint(false, true, false)],
  ["search", ["R0", "R1"], hint(false, false, true)],
];

describe("hintsOf", () => {
  it.each(rows)("%s %o", (tool, risks, expected) => {
    expect(hintsOf(tool, caps(...risks))).toEqual(expected);
  });
});
