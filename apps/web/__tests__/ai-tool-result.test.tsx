// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ToolUIPart } from "ai";
import en from "@/messages/en.json";
import { AiToolResult } from "@/components/ai/ai-tool-result";
import { UNKNOWN_OUTCOME_TEXT } from "@/lib/ai-unknown-outcome";

function show(errorText: string) {
  const part = {
    type: "tool-createDraftExpense",
    toolCallId: "c1",
    state: "output-error",
    input: {},
    errorText,
  } as ToolUIPart;
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiToolResult part={part} disabled={false} onRespond={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

function renderPart(part: Record<string, unknown>) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiToolResult
        part={part as never}
        disabled={false}
        onRespond={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}

describe("AiToolResult", () => {
  afterEach(cleanup);

  it("does not call a lost result failed", () => {
    show(UNKNOWN_OUTCOME_TEXT);
    expect(screen.getByText("Not confirmed")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("calls an error failed", () => {
    show("boom");
    expect(screen.getByText("Failed")).toBeTruthy();
  });

  it("shows only a neutral line when a read tool failed", () => {
    const { container } = renderPart({
      type: "tool-getRevenueSummary",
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
