// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({
  draft: vi.fn(),
  publish: vi.fn(),
  creditDraft: vi.fn(),
  creditPublish: vi.fn(),
  quote: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: h.refresh }),
}));
vi.mock("@/app/(app)/invoices/sale-form-actions", () => ({
  createInvoice: h.draft,
  createIssuedInvoice: h.publish,
  createCreditNote: h.creditDraft,
  createIssuedCreditNote: h.creditPublish,
  createQuote: h.quote,
}));

import {
  useSaleSubmit,
  type SaleTarget,
} from "@/app/(app)/invoices/new/use-sale-submit";

type Save = ReturnType<typeof useSaleSubmit>["save"];
type Values = Parameters<Save>[1];

const CONTACT = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const SOURCE = "33333333-3333-4333-8333-333333333333";
const LINES = [
  {
    name: "Work",
    quantity: "2",
    unitPrice: "50.00",
    taxCategory: "standard" as const,
    taxRate: "24",
  },
];

const invoiceValues: Values = {
  contactId: CONTACT,
  issueDate: "2026-12-01",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: ATTEMPT,
  lines: LINES,
};
const creditValues: Values = {
  invoiceId: SOURCE,
  issueDate: "2026-12-02",
  reason: "return",
  attemptId: ATTEMPT,
  lines: LINES,
};

const invoiceTarget: SaleTarget = { kind: "invoice", baseCurrency: "EUR" };
const creditTarget: SaleTarget = {
  kind: "credit_note",
  baseCurrency: "EUR",
  invoice: {
    invoiceId: SOURCE,
    contactId: CONTACT,
    currencyCode: "EUR",
    exchangeRate: "1",
    pricesIncludeTax: false,
  },
};

const ok = (
  id: string,
  status: "draft" | "issued" = "draft",
  replayed = false,
) => ({
  ok: true as const,
  data: { id, status, replayed },
});
const refusal = (reason: string) => ({
  ok: false as const,
  error: {
    code: "conflict",
    message: "",
    issues: [{ path: "reason", message: reason }],
  },
});

const cases = [
  {
    name: "invoice",
    target: invoiceTarget,
    values: invoiceValues,
    draft: h.draft,
    publish: h.publish,
    path: "/invoices",
  },
  {
    name: "credit_note",
    target: creditTarget,
    values: creditValues,
    draft: h.creditDraft,
    publish: h.creditPublish,
    path: "/credit-notes",
  },
];

/** A quote is only ever saved as a draft. */
const quoteCase = {
  name: "quote",
  target: { kind: "quote", baseCurrency: "EUR" } as SaleTarget,
  values: { ...invoiceValues, validUntil: "2026-12-31" } as Values,
  draft: h.quote,
  publish: vi.fn(),
  path: "/quotes",
};

function mount(target: SaleTarget) {
  const { result } = renderHook(() => useSaleSubmit(target));
  const save: Save = async (publish, values) => {
    await act(async () => {
      result.current.save(publish, values);
    });
  };
  return { result, save };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSaleSubmit", () => {
  it.each([...cases, quoteCase])(
    "$name: opens the document after a successful draft save",
    async ({ target, values, draft, publish, path }) => {
      draft.mockResolvedValue(ok("inv1"));
      const { result, save } = mount(target);

      await save(false, values);
      await vi.waitFor(
        () => expect(h.push).toHaveBeenCalledWith(`${path}/inv1`),
        { timeout: 1000 },
      );

      expect(draft).toHaveBeenCalledTimes(1);
      expect(result.current.outcome).toBeNull();
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "$name: opens the document after a successful publish save",
    async ({ target, values, draft, publish, path }) => {
      publish.mockResolvedValue(ok("inv2", "issued"));
      const { result, save } = mount(target);

      await save(true, values);
      await vi.waitFor(
        () => expect(h.push).toHaveBeenCalledWith(`${path}/inv2`),
        { timeout: 1000 },
      );

      expect(publish).toHaveBeenCalledTimes(1);
      expect(draft).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "$name: builds an input with contactId, attemptId and taxed lines",
    async ({ target, values, draft }) => {
      draft.mockResolvedValue(ok("inv1"));
      const { save } = mount(target);

      await save(false, values);
      await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(1), {
        timeout: 1000,
      });

      expect(draft).toHaveBeenCalledWith(
        expect.objectContaining({
          contactId: CONTACT,
          attemptId: ATTEMPT,
          lines: [expect.objectContaining({ taxes: expect.any(Array) })],
        }),
      );
    },
  );

  it.each(cases)(
    "$name: keeps the kept answer as the outcome instead of navigating",
    async ({ target, values, publish }) => {
      const kept = ok("inv3", "issued", true);
      publish.mockResolvedValue(kept);
      const { result, save } = mount(target);

      await save(true, values);
      await vi.waitFor(
        () => expect(result.current.outcome).toEqual({ kept: kept.data.id }),
        {
          timeout: 1000,
        },
      );

      expect(h.push).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "$name: keeps a refusal as the outcome",
    async ({ target, values, draft }) => {
      const no = refusal("period_closed");
      draft.mockResolvedValue(no);
      const { result, save } = mount(target);

      await save(false, values);
      await vi.waitFor(
        () => expect(result.current.outcome).toEqual({ refused: no.error }),
        {
          timeout: 1000,
        },
      );

      expect(h.push).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "$name: reports a lost answer",
    async ({ target, values, draft }) => {
      draft.mockRejectedValue(new Error("lost"));
      const { result, save } = mount(target);

      await save(false, values);
      await vi.waitFor(() => expect(result.current.outcome).toBe("lost"), {
        timeout: 1000,
      });

      expect(h.push).not.toHaveBeenCalled();
    },
  );

  it.each(cases)(
    "$name: opens the document when the same content is resent after a kept answer",
    async ({ target, values, publish, path }) => {
      const kept = ok("inv9", "issued", true);
      publish.mockResolvedValue(kept);
      const { result, save } = mount(target);

      await save(true, values);
      await vi.waitFor(
        () => expect(result.current.outcome).toEqual({ kept: kept.data.id }),
        {
          timeout: 1000,
        },
      );
      expect(h.push).not.toHaveBeenCalled();

      await save(true, values);
      await vi.waitFor(
        () => expect(h.push).toHaveBeenCalledWith(`${path}/inv9`),
        { timeout: 1000 },
      );
    },
  );

  it.each(cases)(
    "$name: keeps the notice when the resent content differs",
    async ({ target, values, publish }) => {
      const kept = ok("inv9", "issued", true);
      let calls = 0;
      publish.mockImplementation(async () => {
        calls += 1;
        return kept;
      });
      const { result, save } = mount(target);

      await save(true, values);
      await vi.waitFor(
        () => expect(result.current.outcome).toEqual({ kept: kept.data.id }),
        {
          timeout: 1000,
        },
      );

      await save(true, { ...values, issueDate: "2026-12-03" });
      await vi.waitFor(() => expect(calls).toBe(2), { timeout: 1000 });
      await vi.waitFor(
        () => expect(result.current.outcome).toEqual({ kept: kept.data.id }),
        {
          timeout: 1000,
        },
      );
      expect(h.push).not.toHaveBeenCalled();
    },
  );

  it("is pending during the call and clears the outcome before a new save", async () => {
    let resolve: (value: unknown) => void = () => {};
    h.draft.mockImplementation(
      () =>
        new Promise((resolveAnswer) => {
          resolve = resolveAnswer;
        }),
    );
    const { result, save } = mount(invoiceTarget);

    await save(false, invoiceValues);
    await vi.waitFor(() => expect(result.current.pending).toBe(true), {
      timeout: 1000,
    });

    await act(async () => {
      resolve(refusal("first"));
    });
    await vi.waitFor(
      () =>
        expect(result.current.outcome).toEqual({
          refused: refusal("first").error,
        }),
      { timeout: 1000 },
    );

    await save(false, invoiceValues);
    expect(result.current.outcome).toBeNull();

    await act(async () => {
      resolve(refusal("second"));
    });
    await vi.waitFor(
      () =>
        expect(result.current.outcome).toEqual({
          refused: refusal("second").error,
        }),
      { timeout: 1000 },
    );
  });

  it("opens a replayed draft", async () => {
    h.draft.mockResolvedValue(ok("inv4", "draft", true));
    const { result, save } = mount(invoiceTarget);

    await save(false, invoiceValues);
    await vi.waitFor(
      () => expect(h.push).toHaveBeenCalledWith("/invoices/inv4"),
      { timeout: 1000 },
    );

    expect(result.current.outcome).toBeNull();
  });

  it("carries the source invoice as a credit on the credit input", async () => {
    h.creditDraft.mockResolvedValue(ok("cn1"));
    const { save } = mount(creditTarget);

    await save(false, creditValues);
    await vi.waitFor(() => expect(h.creditDraft).toHaveBeenCalledTimes(1), {
      timeout: 1000,
    });

    expect(h.creditDraft).toHaveBeenCalledWith(
      expect.objectContaining({ credits: [{ documentId: SOURCE }] }),
    );
  });

  it("refreshes the page when the server refuses over the credit cap", async () => {
    const no = refusal("over_credit");
    h.creditPublish.mockResolvedValue(no);
    const { result, save } = mount(creditTarget);

    await save(true, creditValues);
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1), {
      timeout: 1000,
    });

    expect(result.current.outcome).toEqual({ refused: no.error });
    expect(h.push).not.toHaveBeenCalled();
  });

  it("calls no action for a value the form schema refuses", async () => {
    const { result, save } = mount(invoiceTarget);

    await save(false, { ...invoiceValues, contactId: "" });
    await vi.waitFor(() => expect(result.current.outcome).not.toBeNull(), {
      timeout: 1000,
    });

    expect(h.draft).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(result.current.outcome).toMatchObject({
      refused: { key: "invalidValue", field: "contactId" },
    });
    expect(h.push).not.toHaveBeenCalled();
  });
});
