// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import en from "../../messages/en.json";
import { NumberFormatProvider } from "../../components/providers/number-format-provider";
import {
  BillForm,
  type BillFormProps,
} from "@/app/(app)/expenses/new/bill-form";
import { emptyFields } from "@/app/(app)/expenses/new/form-values";
import { fieldsOfBill } from "@/app/(app)/expenses/new/stored-fields";
import { execute, type CapabilityName } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, setupDb } from "../helpers/capability-fixtures";

// The form with the real actions and capabilities behind it: what a save
// answers is what decides where the form goes next.

const h = vi.hoisted(() => ({ db: undefined as unknown, push: vi.fn() }));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Only the web session is replaced: the capability runs on the test database.
vi.mock("@/lib/capabilities", async (original) => {
  const real = await original<typeof import("@/lib/capabilities")>();
  return {
    ...real,
    runAction: async (name: CapabilityName, input: unknown) => {
      const { ctxFor } = await import("../helpers/capability-fixtures");
      return real.execute(name, input, ctxFor(h.db as never));
    },
  };
});
vi.mock("@/app/(app)/expenses/bill-receipt-actions", () => ({
  uploadReceipt: vi.fn(),
  addReceiptToDocument: vi.fn(),
}));
vi.mock("@/app/(app)/expenses/bill-supplier-actions", () => ({
  findContactByTaxId: vi.fn(async () => ({
    ok: true,
    data: { contact: null },
  })),
  addSupplierContact: vi.fn(),
}));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ getSaleRate: vi.fn() }));
vi.mock("@/app/(app)/contacts/actions", () => ({ createContact: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  h.db = db;
  setSharedDb(db);
});
afterAll(async () => {
  await teardown();
});

const show = (over: Partial<BillFormProps> = {}) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value="us">
        <BillForm
          contacts={[]}
          groups={[]}
          categories={[]}
          baseCurrency="EUR"
          defaultTaxRate="24"
          initial={emptyFields("EUR", "2026-12-30")}
          stored={{ recorded: false, extras: {} }}
          {...over}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
const type = (el: Element, value: string) =>
  act(async () => fireEvent.change(el, { target: { value } }));
const save = () =>
  act(async () => fireEvent.click(screen.getByTestId("expense-save")));
const opened = () =>
  vi.waitFor(() => expect(h.push).toHaveBeenCalled(), { timeout: 10_000 });

describe("the expense form and the real actions", () => {
  it("opens the expense it saved, and again after an edit", async () => {
    show();
    await type(
      screen.getByPlaceholderText("Select or type a supplier"),
      "Real Acme",
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: en.invoices.addItem }),
      ),
    );
    await type(screen.getByPlaceholderText(en.invoices.itemName), "Rent");
    await type(screen.getByRole("textbox", { name: "Unit price" }), "100");
    await save();
    await opened();

    const [made] = await db
      .select()
      .from(documents)
      .where(eq(documents.counterpartyName, "Real Acme"));
    expect(h.push).toHaveBeenCalledWith(`/expenses/${made.id}`);

    cleanup();
    h.push.mockClear();
    const read = await execute("get_bill", { id: made.id }, ctxFor(db));
    if (!read.ok) throw new Error(read.error.message);
    const { fields, stored } = fieldsOfBill(read.data as never, "EUR");
    show({
      initial: fields,
      stored,
      edit: {
        id: made.id,
        kind: "bill",
        version: (read.data as { version: string }).version,
        paidOnMode: "field",
        locked: false,
      },
    });
    await type(screen.getByLabelText(en.expenses.notes), "seen");
    await save();
    await opened();
    expect(h.push).toHaveBeenCalledWith(`/expenses/${made.id}`);
  });
});
