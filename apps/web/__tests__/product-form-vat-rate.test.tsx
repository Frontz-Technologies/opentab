// @vitest-environment jsdom
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { products } from "@opentab/db/schema";
import { createExecutor, formDataToObject, registry } from "@/lib/capabilities";
import type { VatRate } from "@/lib/country";
import en from "../messages/en.json";
import { setSharedDb } from "./helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "./helpers/capability-fixtures";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);

const state = vi.hoisted(() => ({
  run: null as null | ((n: string, i: object) => Promise<unknown>),
}));
vi.mock("@/app/(app)/products/actions", () => ({
  createProduct: (fd: FormData) =>
    state.run!("create_product", formDataToObject(fd)),
  updateProduct: (id: string, fd: FormData) =>
    state.run!("update_product", { ...formDataToObject(fd), id }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ProductForm } from "@/app/(app)/products/new/product-form";

// jsdom lacks what Radix Select asks of a browser.
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
Element.prototype.releasePointerCapture = () => {};

const vatRates: VatRate[] = [
  { rate: 24, label: "24%", isDefault: true },
  { rate: 13, label: "13%", isDefault: false },
  { rate: 0, label: "0%", isDefault: false },
];

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  const execute = createExecutor(registry);
  state.run = (name, input) => execute(name, input, ctxFor(db));
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(products);
});
afterEach(cleanup);

async function seed(vatRate: string | null) {
  const [row] = await db
    .insert(products)
    .values({
      orgId: ORG,
      name: "Seed",
      unitPrice: "10.00",
      unitCode: "HUR",
      rate: vatRate,
    })
    .returning();
  return row!;
}

async function stored(id: string) {
  const [row] = await db.select().from(products).where(eq(products.id, id));
  return row!.rate;
}

function renderEdit(product: Awaited<ReturnType<typeof seed>>) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProductForm product={product} vatRates={vatRates} />
    </NextIntlClientProvider>,
  );
  return screen.getAllByRole("combobox")[2]!;
}

async function choose(trigger: HTMLElement, name: string) {
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name }));
}

async function save() {
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Product saved successfully");
}

describe("product form VAT rate", () => {
  it("shows the stored rate", async () => {
    expect(renderEdit(await seed("24.00")).textContent).toBe("24%");
  });

  it("shows the placeholder when there is no rate", async () => {
    expect(renderEdit(await seed(null)).textContent).toBe("---");
  });

  it("keeps the stored rate when saved untouched", async () => {
    const p = await seed("13.00");
    renderEdit(p);
    await save();
    expect(await stored(p.id)).toBe("13.0000");
  });

  it("clears the rate to none, not 0%", async () => {
    const p = await seed("24.00");
    const trigger = renderEdit(p);
    await choose(trigger, "Use default rate");
    await waitFor(() => expect(trigger.textContent).toBe("---"));
    await save();
    expect(await stored(p.id)).toBeNull();
  });

  it("shows a stored rate that the country list does not offer", async () => {
    expect(renderEdit(await seed("17.00")).textContent).toBe("17%");
  });

  it("keeps a stored rate outside the list when saved untouched", async () => {
    const p = await seed("5.50");
    expect(renderEdit(p).textContent).toBe("5.5%");
    await save();
    expect(await stored(p.id)).toBe("5.5000");
  });

  it("offers the stored off-list rate again after choosing another rate", async () => {
    const p = await seed("17.00");
    const trigger = renderEdit(p);
    await choose(trigger, "24%");
    await waitFor(() => expect(trigger.textContent).toBe("24%"));
    await choose(trigger, "17%");
    await waitFor(() => expect(trigger.textContent).toBe("17%"));
    await save();
    expect(await stored(p.id)).toBe("17.0000");
  });

  it("offers the stored off-list rate again after choosing the default rate", async () => {
    const p = await seed("5.50");
    const trigger = renderEdit(p);
    await choose(trigger, "Use default rate");
    await waitFor(() => expect(trigger.textContent).toBe("---"));
    await choose(trigger, "5.5%");
    await waitFor(() => expect(trigger.textContent).toBe("5.5%"));
    await save();
    expect(await stored(p.id)).toBe("5.5000");
  });

  it("lists the stored off-list rate once, not twice, after a change", async () => {
    const trigger = renderEdit(await seed("17.00"));
    await choose(trigger, "17%");
    await userEvent.setup().click(trigger);
    expect(await screen.findAllByRole("option", { name: "17%" })).toHaveLength(
      1,
    );
  });

  it("shows no extra option for a product without a stored rate", async () => {
    const trigger = renderEdit(await seed(null));
    await userEvent.setup().click(trigger);
    expect(await screen.findAllByRole("option")).toHaveLength(vatRates.length);
  });

  it("offers no 0%, and no rate field for another category", async () => {
    const p = await seed("24.00");
    renderEdit(p);
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("combobox")[2]!);
    expect(screen.queryByRole("option", { name: "0%" })).toBeNull();
    await user.keyboard("{Escape}");
    await choose(screen.getAllByRole("combobox")[1]!, "Exempt");
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
    await save();
    expect(await stored(p.id)).toBeNull();
  });

  it("keeps the rate when the field is missing from the form", async () => {
    const p = await seed("24.00");
    const { updateProduct } = await import("@/app/(app)/products/actions");
    const fd = new FormData();
    fd.set("name", "Renamed");
    await updateProduct(p.id, fd);
    expect(await stored(p.id)).toBe("24.0000");
  });
});
