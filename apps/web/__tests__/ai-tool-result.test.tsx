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

const getProposalCard = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/proposals/actions", () => ({
  approveProposal: vi.fn(),
  editProposalFields: vi.fn(),
  getProposalCard,
  rejectProposalCard: vi.fn(),
}));

function show(errorText: string) {
  const part = {
    type: "tool-createDraftInvoice",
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

  it("shows the stored proposal of an expense, not the model's words", async () => {
    getProposalCard.mockResolvedValue({
      ok: false,
      error: { code: "not_found" },
    });
    renderPart({
      type: "tool-bookExpense",
      toolCallId: "c1",
      state: "output-available",
      input: {},
      output: { proposalId: "p-1", status: "waiting_for_approval" },
    });
    expect(
      await screen.findByText("This proposal was not found."),
    ).toBeTruthy();
    expect(getProposalCard).toHaveBeenCalledWith("p-1");
    expect(screen.queryByText("Created")).toBeNull();
  });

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
    expect(screen.getByText("Create draft invoice")).toBeTruthy();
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
    ["en", en, "Book expense"],
    ["el", el, "Καταχώριση εξόδου"],
    ["es", es, "Registrar gasto"],
  ])("shows a write tool name in %s", (locale, messages, name) => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <AiToolResult
          part={
            {
              type: "tool-bookExpense",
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

  it("has a name in every language for every read call of the chat and every write tool", async () => {
    const { registry } = await import("@/lib/capabilities");
    const { callKey } = await import("@/components/ai/tool-call-key");
    const keys = [
      "bookExpense",
      "createDraftInvoice",
      "describe",
      // Saved threads of the version before the shared tools.
      "search_contacts",
      ...registry.capabilities
        .filter((c) => c.effect === "read" && c.surfaces.includes("agent"))
        .map((c) =>
          callKey(c.operation, {
            entity: c.entity,
            action: c.action,
          }),
        ),
    ];
    const expected = [...new Set(keys)].sort();
    for (const messages of [en, el, es]) {
      expect(Object.keys(messages.ai.tool.names).sort()).toEqual(expected);
    }
  });

  describe("the shared tools", () => {
    const call = (tool: string, input: unknown, output: unknown) => ({
      type: `tool-${tool}`,
      toolCallId: `c-${tool}`,
      state: "output-available",
      input,
      output,
    });
    const search = (output: unknown) =>
      call("search", { entity: "contact", input: { query: "Acme" } }, output);

    it.each([
      ["en", en, "Search contacts"],
      ["el", el, "Αναζήτηση επαφών"],
      ["es", es, "Buscar contactos"],
    ])("names a read of a record in %s", (locale, messages, name) => {
      const { container } = render(
        <NextIntlClientProvider locale={locale} messages={messages}>
          <AiToolResult
            part={search({ contacts: [{ name: "Hidden Co" }] }) as never}
            disabled={false}
            onRespond={vi.fn()}
          />
        </NextIntlClientProvider>,
      );
      expect(container.textContent).toContain(name);
      expect(container.textContent).not.toContain("Hidden Co");
    });

    it("shows a failure that came back as a result as a failure", () => {
      const { container } = renderPart(
        search({ error: { code: "not_found", message: "Contact not found" } }),
      );
      const text = container.textContent ?? "";
      expect(text).toContain("This action failed.");
      expect(text).toContain("Failed");
      expect(text).not.toContain("Done");
      expect(text).not.toContain("Data loaded");
      expect(text).not.toContain("Search contacts");
      expect(text).not.toContain("Contact not found");
    });

    it("shows nothing for an input the tool refused, as for an input the model corrects", () => {
      const { container } = renderPart(
        search({ error: { code: "invalid_input", message: "bad" } }),
      );
      expect(container.textContent).toBe("");
    });

    it("draws the card of a report, as for the saved calls of earlier versions", () => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      const output = {
        period: { start: "2026-01-01", end: "2026-03-31" },
        total: 1234.5,
        invoiceCount: 3,
        comparison: {
          start: "2025-01-01",
          end: "2025-03-31",
          total: 1000,
          deltaPercent: 23.5,
        },
        series: [{ month: "2026-01", total: 400 }],
        meta: {
          currency: "EUR",
          timeZone: "Europe/Athens",
          asOfDate: "2026-07-15",
          basis: { dateField: "issue_date", amounts: "gross_incl_vat" },
          sources: [],
          sourceCount: 3,
          lastSynced: null,
        },
      };
      const input = { entity: "insight", action: "get_revenue_summary" };
      const text = (tool: string, toolInput: unknown) => {
        const r = renderPart(call(tool, toolInput, output));
        const t = r.container.textContent ?? "";
        r.unmount();
        return t;
      };
      const sharedText = text("report", input);
      // A saved thread holds the call as `act`, or as the named tool.
      expect(text("act", input)).toBe(sharedText);
      const old = renderPart(call("get_revenue_summary", {}, output));
      expect(sharedText).toContain("Revenue");
      expect(sharedText).toBe(old.container.textContent);
    });
  });
});
