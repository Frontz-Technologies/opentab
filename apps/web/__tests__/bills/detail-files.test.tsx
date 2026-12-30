// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import { storedBill } from "./bill-detail-fixture";

vi.mock("next-intl/server", async () => {
  const { createTranslator } =
    await vi.importActual<typeof import("next-intl")>("next-intl");
  const messages = (await import("../../messages/en.json")).default;
  return {
    getTranslations: async (namespace: "expenses") =>
      createTranslator({ locale: "en", messages, namespace }),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/expenses/bill-receipt-actions", () => ({
  addReceiptToDocument: vi.fn(),
}));
vi.mock("@/app/(app)/expenses/bill-file-actions", () => ({
  addExpenseFile: vi.fn(),
  removeExpenseFile: vi.fn(),
}));

const { BillFiles } = await import("@/app/(app)/expenses/[id]/bill-files");
const { BillFacts } = await import("@/app/(app)/expenses/[id]/bill-facts");

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="eu">{node}</NumberFormatProvider>
    </NextIntlClientProvider>,
  );

const file = {
  fileId: "f1",
  name: "receipt.pdf",
  size: 2048,
  storageKey: "org/expenses/f1.pdf",
};
const block = async (files: (typeof file)[], canEdit: boolean) =>
  wrap(
    await BillFiles({
      documentId: "b1",
      files: files as Parameters<typeof BillFiles>[0]["files"],
      canEdit,
    }),
  );

describe("the files of an expense", () => {
  it("lists a file with its size and a download, and no way to change it for a viewer", async () => {
    const out = await block([file], false);
    expect(out).toContain("receipt.pdf");
    expect(out).toContain("2.0 KB");
    expect(out).toContain('href="/api/files/org/expenses/f1.pdf"');
    expect(out).not.toContain("<button");
  });

  it("offers add and remove to a role that may change it", async () => {
    const out = await block([file], true);
    expect(out.match(/<button/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("is not shown without files to a viewer", async () => {
    expect(await block([], false)).toBe("");
    expect(await block([], true)).toContain(en.expenses.attachments);
  });
});

describe("the facts of an expense", () => {
  it("names the supplier and the supplier's number", async () => {
    const bill = storedBill({ number: "A-7" });
    const out = wrap(await BillFacts({ bill }));
    expect(out).toContain("Acme");
    expect(out).toContain("A-7");
  });
});
