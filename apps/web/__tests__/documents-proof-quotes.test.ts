import { describe, expect, it } from "vitest";
import { classifyExtraction } from "@/lib/documents/classify-extraction";
import { paidProofOf } from "@/lib/documents/paid-proof";
import { normalizeExtractedData } from "@/lib/expenses/ai-extraction";

/**
 * What counts as proof, quote by quote. The reader is taken to answer
 * "paid in full" for every row, so the words and amounts alone decide.
 */

const PAID: string[] = [
  "CASH 130.00 CHANGE DUE 6.00",
  "CASH 130.00 CHANGE 6.00",
  "ΠΛΗΡΩΤΕΟ 124,00 ΜΕΤΡΗΤΑ 124,00",
  "TOTAL A PAGAR 124,00 TARJETA 124,00",
  "Zu zahlen 124,00 Bar 130,00 Rückgeld 6,00",
  "Zahlung erfolgt",
  "Kreditkarte 124,00",
  "ΕΓΚΡΙΣΗ 123456 VISA 124,00",
  "PAID Balance due $0.00",
  "Payment received",
  "Payment received. Please keep this receipt",
  "Paid on December 14, 2026",
  "Visa ending in 4242 124.00",
  "Apple Pay 124.00",
  "Google Pay €124.00",
  "COBRADO",
  "Bizum 124,00 €",
  // en
  "PAID",
  "Paid in full",
  "PAID IN FULL - thank you",
  "Fully paid",
  "Paid 124.00",
  "Paid: €124.00",
  "Paid 124 EUR",
  "€124.00 paid by card",
  "Paid by credit card",
  "Paid in cash",
  "Paid with Visa ending 0000 on 14 December 2026",
  "Paid on 14/12/2026",
  "Total 124.00 PAID",
  "CARD 124.00",
  "Debit card 124.00 contactless",
  "MASTERCARD **** 1234 APPROVED 124.00",
  "VISA 1111 APPROVED 124.00",
  "Amex 124.00 auth code 004512",
  "CASH 124.00",
  "CASH TENDERED 150.00 CHANGE 26.00",
  "TOTAL 124.00 CASH 130.00 CHANGE 6.00",
  "Total: 124.00 Card: 124.00 Balance: 0.00",
  "Amount to pay 124.00 Cash 124.00",
  "GIFT VOUCHER 24.00 CASH 100.00 TOTAL 124.00",
  "PAID 14-12-2026 12:30:22",
  // el
  "ΕΞΟΦΛΗΘΗΚΕ",
  "Εξοφλημένο",
  "Εξοφλήθηκε στις 14/12/2026",
  "Πληρώθηκε με κάρτα",
  "ΜΕΤΡΗΤΑ 130,00 ΡΕΣΤΑ 6,00",
  "ΚΑΡΤΑ 124,00",
  "ΣΥΝΟΛΟ 124,00 ΚΑΡΤΑ VISA 124,00",
  "ΜΕΤΡΗΤΑ 124,00 ΕΥΧΑΡΙΣΤΟΥΜΕ",
  "Πληρωτέο ποσό 124,00 Κάρτα 124,00",
  // es
  "PAGADO",
  "Pagado con tarjeta",
  "Pagado en efectivo",
  "Pago recibido",
  "Pagado el 14 de diciembre de 2026",
  "EFECTIVO 130,00 CAMBIO 6,00",
  "TARJETA 124,00 EUR",
  "Importe 124,00 Tarjeta 124,00",
  "Total 124,00 Efectivo 124,00 Gracias",
  // de
  "BEZAHLT",
  "Bezahlt am 14.12.2026",
  "Betrag dankend erhalten",
  "Zahlung erhalten",
  "Bar 124,00",
  "EC-Karte 124,00",
  "Girocard 124,00 kontaktlos",
  "Summe 124,00 Gegeben 130,00 Rückgeld 6,00",
  "Mit Karte bezahlt",
  "124,00 € bezahlt",
];

const NOT_PROOF: string[] = [
  "To be paid 124.00",
  "Cash on delivery 124.00",
  "Να εξοφληθεί 124,00",
  "Αντικαταβολή μετρητά 124,00",
  "Debe ser pagado",
  "Noch zu bezahlen bar",
  "Bezahlt bis 14.01.2027",
  "Payment method: card",
  "Τρόπος πληρωμής: Μετρητά",
  "Forma de pago: efectivo",
  "Zahlungsart: Karte",
  "Visa Mastercard Amex",
  "isn't paid",
  "Paid: No",
  "Paid: 0.00 Total: 124.00",
  "50% paid",
  "Όχι εξοφλημένο",
  "No está pagado",
  "Hälfte bezahlt",
  "Tarjeta no aprobada",
  "Zahlung mit Karte fehlgeschlagen",
  "Quote approved",
  "change of address",
  "Paid ref 50",
  "Paid #50",
  "Paid 050",
  // en
  "UNPAID",
  "Not paid",
  "Partly paid",
  "Paid 50.00",
  "Paid 50.00 of 124.00",
  "Paid -124.00",
  "PAID?",
  "Please pay 124.00",
  "Pay by 14 January",
  "Payment due 14/01/2027",
  "Paid by 14/01/2027",
  "Balance due $0.00",
  "Balance due 124.00 Card 124.00",
  "Amount due 124.00",
  "Cash",
  "Card",
  "APPROVED",
  "APPROVED 124.00",
  "VISA **** 0000 APPROVED code 000000",
  "DECLINED Card 124.00",
  "REFUND 124.00",
  "Total 124.00",
  "We accept Visa",
  "Cash only",
  "Cash or card 124.00",
  "Cash card 124.00",
  "Credit 124.00",
  "Debit 124.00",
  "Deposit 50.00 paid by card",
  "PAID 124.00 50.00",
  "Card 50.00",
  "Paid by card 5000",
  "CASH 100.00 CHANGE 6.00",
  "CASH 130.00",
  "Will be paid by card",
  "Paid cash on collection",
  // el
  "ΑΝΕΞΟΦΛΗΤΟ",
  "Δεν εξοφλήθηκε",
  "Θα πληρωθεί με κάρτα",
  "Πληρωτέο 124,00",
  "Υπόλοιπο 124,00 Μετρητά 124,00",
  "Πληρωμή με μετρητά ή κάρτα",
  "Μετρητά",
  "Επί πιστώσει",
  "Προκαταβολή 50,00 μετρητά",
  "Ακυρώθηκε κάρτα 124,00",
  // es
  "PENDIENTE DE PAGO",
  "No pagado",
  "Pendiente 124,00 Tarjeta 124,00",
  "Se pagará con tarjeta",
  "Pagar antes del 14/01/2027",
  "Contra reembolso efectivo 124,00",
  "Tarjeta rechazada 124,00",
  "Pago parcial 50,00",
  "Devolución tarjeta 124,00",
  "Efectivo",
  // de
  "unbezahlt",
  "Nicht bezahlt",
  "Bitte überweisen Sie 124,00",
  "Zahlbar bis 14.01.2027",
  "Zu zahlen 124,00",
  "Offener Betrag 124,00 Karte 124,00",
  "Wird bar bezahlt",
  "Teilweise bezahlt",
  "Storno Karte 124,00",
  "Karte",
];

const answer = (over: Record<string, unknown>) => ({
  vendorName: "Sample Cafe",
  date: "2026-12-14",
  totalAmount: "124.00",
  currency: "EUR",
  documentType: "receipt",
  paymentStatus: "paid_in_full",
  paymentDemand: "",
  lineItems: [],
  ...over,
});
const verdictOf = (over: Record<string, unknown>) => {
  const data = normalizeExtractedData(answer(over));
  const now = new Date("2026-12-20T12:00:00Z");
  return paidProofOf(data, classifyExtraction(data, now)) === null
    ? "not proof"
    : "paid";
};

describe("the words and amounts of a quote, against a total of 124.00", () => {
  it.each(PAID)("%j is paid", (paymentProof) => {
    expect(verdictOf({ paymentProof })).toBe("paid");
  });

  it.each(NOT_PROOF)("%j is not proof", (paymentProof) => {
    expect(verdictOf({ paymentProof })).toBe("not proof");
  });
});

describe("the reader's own answer", () => {
  it.each(["partly_paid", "to_pay", "failed_or_refunded", "not_stated", "yes"])(
    "%s is not proof",
    (paymentStatus) => {
      expect(verdictOf({ paymentProof: "PAID", paymentStatus })).toBe(
        "not proof",
      );
    },
  );

  it("is not proof when left out", () => {
    expect(verdictOf({ paymentProof: "PAID", paymentStatus: undefined })).toBe(
      "not proof",
    );
  });

  it.each([
    ["CASH 124.00", "Amount to pay 124.00", "paid"],
    ["ΚΑΡΤΑ 124,00", "ΠΛΗΡΩΤΕΟ 124,00", "paid"],
    ["PAID", "Balance due 0.00", "paid"],
    ["PAID", "Amount to pay 124.00", "not proof"],
    ["CASH 124.00", "Balance 74.00", "not proof"],
    ["CASH 124.00", "Due 13/01", "not proof"],
    ["CASH 124.00", "IBAN XX16 0110", "not proof"],
  ])("%j with the demand %j is %s", (paymentProof, paymentDemand, want) => {
    expect(verdictOf({ paymentProof, paymentDemand })).toBe(want);
  });
});
