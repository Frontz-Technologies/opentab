// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AiConfirmation } from "../components/ai/ai-confirmation";

const expenseInput = {
  expenseDate: "2026-04-13",
  contactName: "Acme Co",
  items: [{ name: "Office supplies" }],
};

function renderCard(
  props: Partial<React.ComponentProps<typeof AiConfirmation>> = {},
) {
  const onRespond = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiConfirmation
        toolName="createDraftExpense"
        input={expenseInput}
        onRespond={onRespond}
        {...props}
      />
    </NextIntlClientProvider>,
  );
  return onRespond;
}

describe("AiConfirmation", () => {
  it("shows the details built from the tool input", () => {
    renderCard();

    expect(screen.getByText("Create draft expense")).toBeTruthy();
    expect(screen.getByText("Expense date: 2026-04-13")).toBeTruthy();
    expect(screen.getByText("Line items: 1")).toBeTruthy();
    expect(screen.getByText("Supplier: Acme Co")).toBeTruthy();
  });

  it("shows the invoice details for createDraftInvoice", () => {
    renderCard({
      toolName: "createDraftInvoice",
      input: { contactId: "c-1", issueDate: "2026-04-13", items: [] },
    });

    expect(screen.getByText("Create draft invoice")).toBeTruthy();
    expect(screen.getByText("Contact ID: c-1")).toBeTruthy();
    expect(screen.getByText("Issue date: 2026-04-13")).toBeTruthy();
  });

  it("calls onRespond(true) on Approve", () => {
    const onRespond = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("calls onRespond(false) on Reject", () => {
    const onRespond = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("disables both buttons when disabled", () => {
    renderCard({ disabled: true });

    const approve = screen.getByRole("button", {
      name: "Approve",
    }) as HTMLButtonElement;
    const reject = screen.getByRole("button", {
      name: "Reject",
    }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(reject.disabled).toBe(true);
  });
});
