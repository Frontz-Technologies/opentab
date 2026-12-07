// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AiToolResult } from "../components/ai/ai-tool-result";

function renderPart(part: Record<string, unknown>) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiToolResult
        part={part as never}
        disabled={false}
        onRespond={() => {}}
      />
    </NextIntlClientProvider>,
  );
}

describe("AiToolResult", () => {
  it("shows only a neutral line when a tool failed", () => {
    const { container } = renderPart({
      type: "tool-get_revenue_summary",
      toolCallId: "c1",
      state: "output-error",
      input: {},
      errorText: "select * from invoices where org_id = 'abc': syntax error",
    });
    const text = container.textContent ?? "";
    expect(text).toContain("This action failed.");
    expect(text).not.toMatch(/select|org_id|abc|revenue|Revenue/i);
  });

  it("shows a plain card for a read result, with no JSON and no tool name", () => {
    const { container } = renderPart({
      type: "tool-getRevenueSummary",
      toolCallId: "c2",
      state: "output-available",
      input: {},
      output: { total: 987654, topClients: [{ name: "Hidden Co" }] },
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Data loaded from your books");
    expect(text).not.toMatch(/987654|Hidden Co|Revenue/);
    expect(container.querySelector("pre")).toBeNull();
  });
});
