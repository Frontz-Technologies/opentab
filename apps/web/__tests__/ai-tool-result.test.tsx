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
});
