import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineTool } from "@/lib/assistant/tools/define-tool";

const schema = z.object({ name: z.string() });

describe("defineTool", () => {
  it("exposes the description", () => {
    const result = defineTool({
      description: "test",
      parameters: schema,
      execute: vi.fn(),
    });
    expect(result.description).toBe("test");
  });

  it("hands the schema to the SDK as inputSchema, not parameters", async () => {
    const result = defineTool({
      description: "test",
      parameters: schema,
      execute: vi.fn(),
    });
    expect(result.inputSchema).toBeDefined();
    expect(result.parameters).toBeUndefined();
    const json = await result.inputSchema.jsonSchema;
    expect(json.properties).toHaveProperty("name");
  });

  it("forwards args to execute", async () => {
    const execute = vi.fn().mockResolvedValue("ok");
    const result = defineTool({
      description: "test",
      parameters: schema,
      execute,
    });
    await expect(result.execute({ name: "x" }, {})).resolves.toBe("ok");
    expect(execute).toHaveBeenCalledWith({ name: "x" }, {});
  });
});
