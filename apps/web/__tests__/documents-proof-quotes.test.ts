import { describe, expect, it } from "vitest";
import { DE } from "@/lib/documents/proof-words/de";
import { EL } from "@/lib/documents/proof-words/el";
import { EN } from "@/lib/documents/proof-words/en";
import { ES } from "@/lib/documents/proof-words/es";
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
  "PAID Balance due 0.00 €",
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
  // Card slips.
  "SALE Visa 124.00",
  "PURCHASE Visa 124.00 verified by PIN",
  "TRANSACTION Debit Mastercard 124.00",
  "DEBIT CARD 124.00 Response code 00",
  "ΑΓΟΡΑ ΚΑΡΤΑ 124,00 ΕΓΚΡΙΘΗΚΕ",
  "ΠΩΛΗΣΗ VISA 124,00 ΚΩΔ 123456",
  "ΣΥΝΑΛΛΑΓΗ ΧΡΕΩΣΤΙΚΗ ΚΑΡΤΑ 124,00 ΕΓΚΕΚΡΙΜΕΝΗ POS",
  "VENTA Tarjeta 124,00 OPERACIÓN ACEPTADA",
  "COMPRA Visa débito 124,00 Operación aprobada Aut 123456",
  "Kartenzahlung 124,00 Kundenbeleg",
  "Kartenzahlung Visa 124,00 Genehmigungs-Nr. 123456",
  "Autorisierungsnummer 123456 Girocard 124,00",
  // Tills.
  "Subtotal 100.00 VAT 24% 24.00 Total 124.00 Cash 124.00",
  "Μερικό σύνολο 100,00 Φ.Π.Α. 24,00 Συνολικό ποσό 124,00 Μετρητά 124,00",
  "Πληρωμή με κάρτα 124,00",
  "Είσπραξη μετρητά 124,00",
  "Base imponible 100,00 IVA 24,00 Total 124,00 Entrega 130,00 Cambio 6,00",
  "Zwischensumme 100,00 MwSt 24,00 Bar erhalten 130,00 Zurück 6,00",
  "CASH 130.00 TENDERED 130.00 CHANGE 6.00",
  "TOTAL DUE 124.00 PAID 124.00",
  // Whole phrases.
  "Payment successful",
  "Payment complete",
  "We received your payment",
  "Η πληρωμή ολοκληρώθηκε",
  "Επιτυχής πληρωμή",
  "Λάβαμε την πληρωμή σας",
  "Pago realizado",
  "Pago completado",
  "Hemos recibido su pago",
  "Zahlung erfolgreich",
  // Courtesy words.
  "Invoice paid",
  "Τιμολόγιο εξοφλημένο",
  "Factura pagada",
  "Rechnung bereits bezahlt",
  "Paid online via PayPal",
  "Paid with Stripe",
  // Short months.
  "Paid on 14 Dec. 2026",
  "Paid Dec 14, 2026",
  "Εξοφλήθηκε στις 14 Δεκ 2026",
  "Pagado el 14 dic 2026",
  "Bezahlt am 14. Dez 2026",
  "Paid: €124.00",
  "Paid: 14/12/2026",
  "Paid by Visa card ending in **** 4242",
  // A card slip with no card name: one amount and an approved transaction.
  "--- CARD PAYMENT --- VISA **** **** **** 0000 AMOUNT EUR 124.00 APPROVED code 000000",
  "CONTACTLESS EUR 124.00 TRANSACTION APPROVED",
  "EUR 124.00 TRANSACTION APPROVED",
  "ΠΟΣΟ 124,00 ΣΥΝΑΛΛΑΓΗ ΕΓΚΡΙΘΗΚΕ",
  "IMPORTE 124,00 OPERACIÓN ACEPTADA",
  "Card payment 124.00",
  "CONTACTLESS APPROVED 124.00",
  "PIN VERIFIED APPROVED EUR 124.00",
  "Chip 124.00 authorised",
  "AMOUNT EUR 124.00 APPROVED chip",
  "124.00 approved response code 00",
  "ΠΟΣΟ 124,00 ΑΝΕΠΑΦΗ ΕΓΚΡΙΘΗΚΕ",
  "IMPORTE 124,00 SIN CONTACTO OPERACIÓN AUTORIZADA",
  "Betrag 124,00 kontaktlos genehmigt",
  "VISA 124,00 ΕΓΚΡΙΘΗΚΕ ΚΩΔ. ΕΓΚΡΙΣΗΣ 123456",
  "VISA 124,00 Αρ. έγκρισης 123456",
  "VISA 124,00 Cód. autorización 123456",
  "Visa authorized 124.00",
  "Pago con tarjeta 124,00",
  "Pago tarjeta 124,00",
  "Pago en efectivo 124,00",
  "Τρόπος πληρωμής: Μετρητά 124,00",
  "Tarjeta crédito 124,00",
  "Gegeben bar 130,00 Rückgeld 6,00",
  "Date paid: 14/12/2026",
  "Invoice has been paid",
  "Payment confirmed",
  "Pago efectuado",
  "Pago confirmado",
  "Πληρωμή επιτυχής",
  "Zahlung eingegangen",
  "Paid with Visa 7712",
  "Apple Pay VISA 124.00",
  "Visa Google Pay 124.00",
  "Status: Paid",
  "Invoice status: Paid",
  "Κατάσταση: Εξοφλημένο",
  "Estado: Pagado",
  "Status: Bezahlt",
  "Forma de pago: Tarjeta 124,00",
  "Zahlungsart: Karte 124,00",
  "Visa credit 124.00",
  "VISA CREDIT CARD 124.00",
  "Balance due 124.00 Visa 124.00",
  "Balance due 124.00 Card 124.00",
  "Πληρωμή κάρτας 124,00",
  "Εξοφλήθη",
  "Εξοφλήθη μέσω POS",
  "Κάρτα 124,00 μέσω POS",
  "VISA **** **** **** 0000\nAMOUNT EUR 124.00\nAPPROVED  code 000000",
  "VISA **** 0000 EUR 124.00 APPROVED code 000000",
  "APPROVED code 000000\nVISA **** 0000\nAMOUNT EUR 124.00",
  "--- APPROVED code 000000\n--- VISA **** 0000\nAMOUNT EUR 124.00",
  "VISA ending 0000 AMOUNT 124.00 authorised 123456",
  "ΚΑΡΤΑ **** 0000\nΠΟΣΟ 124,00\nΕΓΚΡΙΣΗ 123456",
  "TARJETA **** 0000\nIMPORTE 124,00\nAUTORIZACIÓN 123456",
  "KARTE **** 0000\nBETRAG 124,00 EUR\nGENEHMIGUNGS-NR. 123456",
  "GIFT VOUCHER 24.00 CASH 100.00 Balance to pay 0.00",
  "GIFT VOUCHER 24.00; CASH 100.00; TOTAL EUR 124.00",
  "CARD 124.00 Remaining balance 0.00",
  "CASH 124.00 Left to pay 0.00",
  "ΜΕΤΡΗΤΑ 124,00; Υπόλοιπο προς πληρωμή 0,00",
  "ΚΑΡΤΑ 124,00 Υπόλοιπο πληρωμής 0,00 €",
  "EFECTIVO 124,00 €; Saldo a pagar 0,00",
  "TARJETA 124,00; Pendiente de pago 0,00",
  "Bar 124,00; Noch zu zahlen 0,00",
  "Karte 124,00 EUR; Noch offen 0,00",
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
  // After "paid:" comes what was paid, when or how.
  "Total 124.00 Paid:",
  "Paid: Total: 124.00",
  "[ ] Paid",
  "(x) Paid",
  "Paid | Unpaid",
  "Paid; 124.00",
  "PAID\u037e",
  // Another currency.
  "Cash $124.00",
  "Paid 124.00 USD",
  "Card £124.00",
  // One amount for each way of paying.
  "CARD 100.00 24.00",
  "Cash 124.00 / Card",
  "Visa 124.00 Mastercard",
  "Paid / Visa Mastercard",
  "Paid cash card",
  // Dashes, brackets, marks and dates.
  "Cash -124.00",
  "Cash \u2013 124.00",
  "Cash \u2212124.00",
  "Cash 124.00-",
  "Paid (124.00)",
  "Card 124.00 ending 50",
  "Card 124.00 \u03bb\u03ae\u03b3\u03b5\u03b9 \u03c3\u03b5 2030",
  "Paid *5000",
  "Paid on 31/12/2099",
  "Paid 14 January 2027",
  "Card 124.00 14/01/2027",
  // Words that never pay by themselves.
  "Payment",
  "Πληρωμή",
  "Sale 124.00",
  "Debit 124.00",
  "Invoice 124.00",
  "PayPal 124.00",
  "VAT 24% 124.00",
  "Response code 05 Visa 124.00",
  "Kartenzahlung",
  "Entrega 124,00 pendiente 124,00",
  "APPROVED EUR 124.00",
  "AMOUNT EUR 124.00 APPROVED",
  "124.00 ref 123456",
  "CONTACTLESS",
  "TRANSACTION APPROVED",
  "TRANSACTION NOT APPROVED EUR 124.00",
  "TRANSACTION APPROVED EUR 50.00",
  "TRANSACTION APPROVED EUR 124.00 124.00",
  "We accept contactless 124.00",
  // A slip with no card name needs an approval and a terminal word.
  "AMOUNT EUR 124.00 APPROVED  code 000000",
  "124.00 approval code 123456",
  "ΠΟΣΟ 124,00 ΕΓΚΡΙΣΗ 123456",
  "ΑΝΕΠΑΦΗ ΣΥΝΑΛΛΑΓΗ 124,00 €",
  "IMPORTE 124,00 AUTORIZACIÓN 123456",
  "Betrag 124,00 EUR Zahlung genehmigt",
  "Betrag 124,00 kontaktlos",
  "Invoice approved ref 4471 Total 124.00",
  "Purchase approval 4471 Total 124.00",
  "Sale approval code 123456 124.00",
  "Τιμολόγιο έγκριση 4471 124,00",
  "Αγορά έγκριση 4471 124,00",
  "Rechnung genehmigt 4471 124,00",
  "Factura aprobada 4471 124,00",
  "Invoice contactless approved 124.00",
  "Invoice transaction approved 124.00",
  "Contactless Total 124.00",
  // A tax word has its own amount, or the quote is no proof.
  "VAT paid",
  "Tax paid 124.00",
  "IVA pagado",
  "ΦΠΑ πληρώθηκε 124,00",
  // An empty field.
  "Paid amount: EUR",
  "Amount paid EUR Total EUR 124.00",
  "Paid Total 124.00",
  "Amount paid",
  "Paid EUR",
  "Date paid",
  "Date paid:",
  // What was handed over counts beside change or a total.
  "Tendered 124.00",
  "Entrega 124,00",
  "Paid on 31/02/2026",
  "Payment method: card 124.00",
  "IMPORTE 124,00 SIN CONTACTO",
  "Sin contacto 124,00",
  "Zahlung erfolgt mit Karte",
  "Zahlung erfolgt per Karte 124,00",
  "Zahlung erfolgt: mit Karte",
  "Zahlung erfolgt bar",
  "VAT 24.00 paid",
  "Tax 124.00 paid",
  "VAT 24% 24.00 PAID",
  "ΦΠΑ 24,00 εξοφλήθηκε",
  "Status:",
  "Status: unpaid",
  "Forma de pago: tarjeta",
  "Zahlungsart: Bar",
  "Forma de pago 124,00",
  "Balance due 124.00",
  "Balance due 74.00 Visa 74.00",
  "Visa credit",
  "Credit 124.00",
  "Πληρωμή κάρτας",
  "Invoice VISA **** 0000 AMOUNT 124.00 approved code 000000",
  "VISA **** 0000 AMOUNT EUR 124.00",
  "VISA **** 0000 AMOUNT EUR 124.00 APPROVED",
  "VISA AMOUNT EUR 124.00 APPROVED code 000000",
  "VISA **** 0000 ref 123456 AMOUNT EUR 124.00",
  "VISA **** 0000 AMOUNT EUR 50.00 APPROVED code 000000",
  "Visa Mastercard **** 0000 Total 124.00 approved code 000000",
  "CASH 100.00 Balance to pay 24.00",
  "CASH 124.00 Left to pay 124.00",
  "Balance to pay 0.00",
  "ΜΕΤΡΗΤΑ 100,00; Υπόλοιπο προς πληρωμή 24,00",
  "EFECTIVO 100,00; Saldo a pagar 24,00",
  "Karte 100,00; Noch offen 24,00",
  "Cash; 124.00",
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
const verdictOf = (
  over: Record<string, unknown>,
  { day = "2026-12-20", orgCurrency = "EUR" } = {},
) => {
  const data = normalizeExtractedData(answer(over));
  const now = new Date(`${day}T12:00:00Z`);
  const reading = classifyExtraction(data, now);
  return paidProofOf(data, reading, now, orgCurrency) === null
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

  it.each([
    ["Paid on 3 January", "2026-12-20", "not proof"],
    ["Paid on 20 December", "2026-12-20", "paid"],
    ["Paid on 20 December", "2027-01-03", "paid"],
    ["Paid on 3 January", "2027-01-03", "paid"],
    ["Paid on 4 January", "2027-01-03", "not proof"],
  ])("%j read on %s is %s", (paymentProof, day, want) => {
    expect(verdictOf({ paymentProof }, { day })).toBe(want);
  });

  it.each([
    ["Paid $124.00", "USD", "paid"],
    ["Paid $124.00", "EUR", "not proof"],
    ["Paid €124.00", "EUR", "paid"],
    ["Paid €124.00", "USD", "not proof"],
  ])(
    "%j with no currency read, in a %s organisation, is %s",
    (paymentProof, orgCurrency, want) => {
      expect(verdictOf({ paymentProof, currency: null }, { orgCurrency })).toBe(
        want,
      );
    },
  );

  it("reads a currency sign against the record's currency", () => {
    const paymentProof = "PAID Balance due $0.00";
    expect(verdictOf({ paymentProof, currency: "USD" })).toBe("paid");
    expect(verdictOf({ paymentProof })).toBe("not proof");
  });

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
    ["PAID", "14/01/2027", "not proof"],
    ["CARD 124.00", "Amount due 124.00 14/01/2027", "not proof"],
    ["PAID", "EUR", "not proof"],
    ["PAID", "approved 123456", "not proof"],
    ["PAID", "Total 124.00", "paid"],
    ["PAID", "Total 74.00", "not proof"],
    ["PAID", "Amount to pay 0.00 USD", "not proof"],
    ["TOTAL DUE 124.00 PAID 124.00", "TOTAL DUE 124.00", "paid"],
  ])("%j with the demand %j is %s", (paymentProof, paymentDemand, want) => {
    expect(verdictOf({ paymentProof, paymentDemand })).toBe(want);
  });
});

describe("the word lists", () => {
  it.each(Object.entries({ EN, EL, ES, DE }))(
    "%s gives each phrase one meaning",
    (_, { months, ...lists }) => {
      const phrases = Object.values(lists).flat();
      expect(phrases.filter((p, i) => phrases.indexOf(p) !== i)).toEqual([]);
      expect(months).toHaveLength(12);
    },
  );
});
