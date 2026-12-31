// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  resolve: vi.fn(),
  resolveCredit: vi.fn(),
  again: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  resolveSendInvoice: h.resolve,
  resolveSendCreditNote: h.resolveCredit,
  cancelCopyInvoice: h.again,
}));

import { SaleCopyActions } from "@/app/(app)/invoices/[id]/sale-copy-actions";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const refused = (reason: string) => ({
  ok: false as const,
  error: {
    code: "invalid_state" as const,
    message: "",
    issues: [{ path: "reason", message: reason }],
  },
});

const ID = "11111111-1111-4111-8111-111111111111";
const copy = (over: object) => ({
  integration: "mydata",
  current: true,
  status: "failed",
  unclear: false,
  ...over,
});
const view = (over: object) => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SaleCopyActions
        sale={
          {
            id: ID,
            kind: "invoice",
            status: "issued",
            notices: [],
            submissions: [],
            sendWaiting: false,
            ...over,
          } as unknown as SaleDetail
        }
      />
    </NextIntlClientProvider>,
  );
};

describe("an unclear send", () => {
  const unclear = { submissions: [copy({ unclear: true })] };

  it("offers nothing when the send is clear", () => {
    view({ submissions: [copy({})] });
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("sends 'It is not there' as absent", async () => {
    h.resolve.mockResolvedValue({ ok: true });
    view(unclear);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Did this document reach the tax authority?",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "It is not there" }));
    await vi.waitFor(() =>
      expect(h.resolve).toHaveBeenCalledWith({
        id: ID,
        integration: "mydata",
        answer: "absent",
      }),
    );
  });

  it("asks for the MARK on 'It is there' and shows the refusal in words", async () => {
    h.resolve.mockResolvedValue(refused("mark_invalid"));
    view(unclear);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Did this document reach the tax authority?",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "It is there" }));
    fireEvent.click(screen.getByRole("button", { name: "It is there" }));
    expect(screen.getByRole("alert").textContent).toContain("not a valid MARK");
    expect(h.resolve).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("MARK"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "It is there" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "not a valid MARK",
    );
    expect(h.resolve).toHaveBeenCalledWith({
      id: ID,
      integration: "mydata",
      answer: "present",
      externalId: "12",
    });
  });

  it("shows the demo text for a demo account", async () => {
    h.resolve.mockResolvedValue({
      ok: false,
      error: {
        code: "forbidden",
        message: "",
        issues: [{ path: "reason", message: "demo" }],
      },
    });
    view(unclear);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Did this document reach the tax authority?",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "It is not there" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The demo account can't do this.",
    );
  });
});

describe("cancelling the copy again", () => {
  const voided = (status: string) => ({
    status: "void",
    notices: ["maybe_valid_at_tax_authority"],
    submissions: [copy({ status })],
  });

  it("queues it for a copy that may be valid", async () => {
    h.again.mockResolvedValue({ ok: true });
    view(voided("confirmed"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel there again" }));
    await vi.waitFor(() => expect(h.again).toHaveBeenCalledWith({ id: ID }));
  });

  it("is hidden for a copy only stated by a person, and says why", () => {
    view(voided("stated"));
    expect(
      screen.queryByRole("button", { name: "Cancel there again" }),
    ).toBeNull();
    expect(screen.getByText(/A person stated/)).toBeTruthy();
  });

  it("is not offered for an invoice that is not void", () => {
    view({ ...voided("confirmed"), status: "issued" });
    expect(
      screen.queryByRole("button", { name: "Cancel there again" }),
    ).toBeNull();
  });
});

describe("a credit note", () => {
  const credit = (over: object) => ({ kind: "credit_note", ...over });

  it("never offers cancelling there again, even when void", () => {
    view(
      credit({
        status: "void",
        notices: ["valid_at_tax_authority"],
        submissions: [copy({ status: "confirmed" })],
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Cancel there again" }),
    ).toBeNull();
    expect(screen.queryByText(/A person stated/)).toBeNull();
  });

  it("resolves the send with its own kind", async () => {
    h.resolveCredit.mockResolvedValue({ ok: true });
    view(credit({ submissions: [copy({ unclear: true })] }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Did this document reach the tax authority?",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "It is not there" }));
    await vi.waitFor(() =>
      expect(h.resolveCredit).toHaveBeenCalledWith({
        id: ID,
        integration: "mydata",
        answer: "absent",
      }),
    );
  });
});
