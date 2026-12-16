import { describe, it, expect } from "vitest";
import { beforeSend } from "@/lib/sentry/before-send";

describe("beforeSend free text", () => {
  it("scrubs tokens and emails from the transaction name", () => {
    const event = {
      transaction: "GET /invoices/x?token=ABC123&email=a@b",
    };

    const result = beforeSend(
      event as never,
      {
        originalException: new Error("x"),
      } as never,
    ) as { transaction: string };

    expect(result.transaction).not.toContain("ABC123");
    expect(result.transaction).not.toContain("a@b");
    expect(result.transaction).toContain("/invoices/x");
  });

  it("scrubs tokens and emails from breadcrumbs while keeping data", () => {
    const event = {
      breadcrumbs: [
        {
          category: "navigation",
          message: "go to jane.doe@example.com",
          data: {
            from: "/invoices/x?token=ABC123",
            to: "/pay/y?email=jane.doe@example.com",
            count: 3,
          },
        },
      ],
    };

    const result = beforeSend(
      event as never,
      {
        originalException: new Error("x"),
      } as never,
    ) as {
      breadcrumbs: Array<{ data?: { count?: number } }>;
    };

    const serialised = JSON.stringify(result.breadcrumbs);
    expect(serialised).not.toContain("ABC123");
    expect(serialised).not.toContain("jane.doe@example.com");
    expect(result.breadcrumbs[0].data?.count).toBe(3);
  });
});
