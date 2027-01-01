// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

import { NotInvoiceList } from "../app/(app)/settings/integrations/mailbox/not-invoice-list";

const files = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    fileName: "<b>offer</b>.pdf",
    fetchedAt: new Date("2031-06-12T10:00:00Z"),
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    fileName: null,
    fetchedAt: new Date("2031-06-13T10:00:00Z"),
  },
];

const show = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <NotInvoiceList files={files} />
    </NextIntlClientProvider>,
  );

afterEach(cleanup);

describe("NotInvoiceList", () => {
  it("shows names as plain text and nothing when the list is empty", () => {
    const { container } = show();
    expect(screen.getByText(/<b>offer<\/b>\.pdf, Jun 12, 2031/)).toBeTruthy();
    expect(screen.getByText(/Unnamed file, Jun 13, 2031/)).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
    cleanup();
    const empty = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <NotInvoiceList files={[]} />
      </NextIntlClientProvider>,
    );
    expect(empty.container.textContent).toBe("");
  });

  it("opens the bill form of the file it imports anyway", () => {
    show();
    const links = screen.getAllByRole("link", { name: "Import anyway" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(
      files.map((f) => `/expenses/new?inbox=${f.id}`),
    );
  });
});
