import { describe, expect, it } from "vitest";
import { saleButtons } from "@/app/(app)/invoices/[id]/sale-buttons";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";

const sale = (over: Record<string, unknown> = {}) =>
  ({
    status: "issued",
    issuer: "external",
    origin: "integration",
    allowedActions: [],
    payments: [],
    submissions: [],
    sendWaiting: false,
    sentAt: null,
    credited: "0.00",
    totals: { payableTotal: "124.00" },
    ...over,
  }) as unknown as SaleDetail;

describe("saleButtons on an invoice issued elsewhere", () => {
  it("offers void, but no send and no credit, to a CSV import", () => {
    const buttons = saleButtons(
      sale({ origin: "import", allowedActions: ["void"] }),
      true,
    );
    expect(buttons.cancel).toBe(true);
    expect(buttons.send).toBe(false);
    expect(buttons.credit).toBe(false);
  });

  it("keeps void hidden for an external invoice from an integration", () => {
    const buttons = saleButtons(sale({ allowedActions: ["void"] }), true);
    expect(buttons.cancel).toBe(false);
  });

  it("asks to void the credit note first for an imported invoice when void is not allowed", () => {
    const buttons = saleButtons(
      sale({ origin: "import", kind: "invoice", allowedActions: [] }),
      true,
    );
    expect(buttons.cancel).toBe(false);
    expect(buttons.cancelCreditFirst).toBe(true);
  });

  it("asks to void a payment first when void is not allowed", () => {
    const buttons = saleButtons(
      sale({
        origin: "import",
        allowedActions: ["record_payment"],
        payments: [{ voidedAt: null }],
      }),
      true,
    );
    expect(buttons.cancelPaymentFirst).toBe(true);
  });
});
