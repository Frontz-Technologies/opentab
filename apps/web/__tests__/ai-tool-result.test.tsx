// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ToolUIPart } from "ai";
import en from "@/messages/en.json";
import el from "@/messages/el.json";
import es from "@/messages/es.json";
import { AiToolResult } from "@/components/ai/ai-tool-result";
import { AI_CONTACT_GONE_TEXT, AI_INPUT_REFUSED_TEXT } from "@/lib/ai-shared";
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
      <AiToolResult part={part as never} disabled={false} onRespond={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

describe("AiToolResult", () => {
  afterEach(cleanup);

  // The catalogue is a large cold import: load it before the 5 s test clock.
  beforeAll(() => import("@/lib/capabilities"), 60_000);

  it("does not call a lost result failed", () => {
    show(UNKNOWN_OUTCOME_TEXT);
    expect(screen.getByText("Not confirmed")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("shows nothing for an input the model was told to correct", () => {
    show(AI_INPUT_REFUSED_TEXT);
    expect(screen.queryByText("Failed")).toBeNull();
    expect(screen.queryByText("Tool")).toBeNull();
    expect(document.body.textContent).toBe("");
  });

  it("says in words that the contact is gone, and not that the action failed", () => {
    show(AI_CONTACT_GONE_TEXT);
    expect(
      screen.getByText(/no longer exists or is not in your organisation/),
    ).toBeTruthy();
    expect(screen.getByText("Not created")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBeNull();
    expect(screen.queryByText("This action failed.")).toBeNull();
    expect(screen.getByText("Create draft expense")).toBeTruthy();
  });

  it("says it in Greek and Spanish too", () => {
    for (const [locale, messages, word] of [
      ["el", el, "δεν υπάρχει πλέον"],
      ["es", es, "ya no existe"],
    ] as const) {
      const { unmount } = render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <AiToolResult
            part={
              {
                type: "tool-createDraftInvoice",
                toolCallId: "c1",
                state: "output-error",
                input: {},
                errorText: AI_CONTACT_GONE_TEXT,
              } as ToolUIPart
            }
            disabled={false}
            onRespond={vi.fn()}
          />
        </NextIntlClientProvider>,
      );
      expect(document.body.textContent).toContain(word);
      unmount();
    }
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

  it.each([
    ["en", en, "Create draft expense"],
    ["el", el, "Δημιουργία προσχεδίου δαπάνης"],
    ["es", es, "Crear borrador de gasto"],
  ])("shows a write tool name in %s", (locale, messages, name) => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <AiToolResult
          part={
            {
              type: "tool-createDraftExpense",
              toolCallId: "c3",
              state: "output-available",
              input: {},
              output: {},
            } as never
          }
          disabled={false}
          onRespond={vi.fn()}
        />
      </NextIntlClientProvider>,
    );
    expect(container.textContent).toContain(name);
  });

  it("has a name in every language for every catalogue and write tool", async () => {
    const { registry } = await import("@/lib/capabilities");
    const keys = [
      "createDraftExpense",
      "createDraftInvoice",
      // Web only until A5a offers it to the chat; its name is ready.
      "get_contact",
      ...registry.capabilities
        .filter((c) => c.effect === "read" && c.surfaces.includes("agent"))
        .map((c) => c.name),
    ].sort();
    for (const messages of [en, el, es]) {
      expect(Object.keys(messages.ai.tool.names).sort()).toEqual(keys);
    }
  });
});
