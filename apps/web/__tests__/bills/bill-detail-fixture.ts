import type { BillDetail } from "@/app/(app)/expenses/[id]/bill-load";

/** A booked bill of 100.00 at 24%, as `get` answers it. */
export function storedBill(
  over: Partial<Record<keyof BillDetail, unknown>> = {},
) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    kind: "bill",
    status: "booked",
    version: "3",
    number: null,
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    exchangeRate: "1.00000000",
    pricesIncludeTax: false,
    amountsMode: "computed",
    contactId: null,
    contactName: null,
    counterpartyName: "Acme",
    counterpartyTaxId: null,
    categoryId: null,
    notes: null,
    internalNotes: null,
    paidOn: null,
    credited: "0.00",
    totals: {
      netTotal: "100.00",
      vatTotal: "24.00",
      payableTotal: "124.00",
      paidTotal: "0.00",
    },
    openBalance: "124.00",
    allowedActions: ["record_payment"],
    notices: [],
    lines: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        position: 1,
        name: "Goods",
        description: null,
        productId: null,
        unitCode: null,
        quantity: "1.0000",
        unitPrice: "100.000000",
        netAmount: "100.00",
        taxes: [
          {
            taxType: "vat",
            categoryCode: "S",
            rate: "24.0000",
            exemptionReasonCode: null,
            exemptionReasonText: null,
            baseAmount: "100.00",
            amount: "24.00",
          },
        ],
      },
    ],
    ...over,
  } as unknown as BillDetail;
}
