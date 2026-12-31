import { describe, expect, it } from "vitest";
import { billFormSchema } from "@/lib/entities";
import { toBillChanges } from "@/lib/invoicing/client";
import {
  emptyFields,
  recordedErrors,
  toValues,
} from "@/app/(app)/expenses/new/form-values";
import {
  fieldsLike,
  fieldsOfBill,
} from "@/app/(app)/expenses/new/stored-fields";
import { storedBill } from "./bill-detail-fixture";

const attempt = { attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22" };

describe("a stored expense in the form", () => {
  it("opens with its own values and sends nothing when nothing changed", () => {
    for (const mode of ["computed", "recorded"]) {
      const bill = storedBill({ amountsMode: mode });
      const { fields, stored } = fieldsOfBill(bill, "EUR");
      const opened = toValues(fields, stored, attempt, "EUR");
      expect(billFormSchema.safeParse(opened).success).toBe(true);
      expect(toBillChanges(opened, opened, "EUR")).toBeNull();
    }
  });

  it("sends the category alone for a paid bill with odd cents (B25, B87)", () => {
    const bill = storedBill({ amountsMode: "recorded", paidOn: "2026-12-14" });
    const { fields, stored } = fieldsOfBill(bill, "EUR");
    const opened = toValues(fields, stored, attempt, "EUR");
    const next = toValues(
      { ...fields, categoryId: "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11" },
      stored,
      attempt,
      "EUR",
    );
    expect(toBillChanges(next, opened, "EUR")).toEqual({
      categoryId: "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11",
    });
  });

  it("sends the corrected net and VAT of a recorded bill as typed (B65)", () => {
    const { fields, stored } = fieldsOfBill(
      storedBill({ amountsMode: "recorded" }),
      "EUR",
    );
    const opened = toValues(fields, stored, attempt, "EUR");
    const [line] = fields.items;
    const next = toValues(
      {
        ...fields,
        amounts: {
          [line.id]: { netAmount: "91.94", vatAmount: "22.06" },
        },
      },
      stored,
      attempt,
      "EUR",
    );
    expect(toBillChanges(next, opened, "EUR")?.lines?.[0]).toMatchObject({
      netAmount: "91.94",
      taxes: [{ amount: "22.06", baseAmount: "91.94" }],
    });
  });

  it("starts 'create like this' with who and how, never date, number, lines or payment", () => {
    const fields = fieldsLike(
      storedBill({ number: "A-1", paidOn: "2026-12-14" }),
      emptyFields("EUR", "2026-12-30"),
    );
    expect(fields).toMatchObject({
      supplierName: "Acme",
      expenseDate: "2026-12-30",
      supplierInvoiceNumber: "",
      paidOn: "",
      items: [],
    });
  });
});

describe("VAT without a rate on a recorded bill", () => {
  it("is marked at the rate", () => {
    const bill = storedBill({ amountsMode: "recorded" });
    const { fields, stored } = fieldsOfBill(bill, "EUR");
    const [item] = fields.items;
    const wrong = recordedErrors(
      { ...fields, items: [{ ...item, taxRate: "0" }] },
      stored,
    );
    expect([...wrong]).toEqual([`${item.id}.taxRate`]);
  });
});
