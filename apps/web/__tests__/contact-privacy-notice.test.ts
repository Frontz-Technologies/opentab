import { describe, expect, it } from "vitest";
import { CONTACT_FIELDS } from "@/lib/capabilities/areas/contact-search";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

/**
 * What `get_contact` can send to the AI provider, as the notice says it.
 * A new contact field fails the first test: read the notice, then add it here.
 */
const NOTICE_COVERS = [
  "name",
  "type",
  "classification",
  "company",
  "firstName",
  "lastName",
  "email",
  "phone",
  "vatNumber",
  "taxIdEnd",
  "countryCode",
  "taxOffice",
  "arGemi",
  "addressLine1",
  "addressLine2",
  "city",
  "postalCode",
  "region",
  "defaultCurrency",
  "defaultLanguage",
  "defaultPaymentTerms",
  "notes",
];

/** The words each language uses for what a contact read can send. */
const WORDS = {
  en: [
    "any detail saved on a contact",
    "name",
    "company",
    "tax office",
    "terms",
  ],
  el: [
    "κάθε στοιχείο που έχει αποθηκευτεί σε μια επαφή",
    "όνομα",
    "εταιρεία",
    "ΔΟΥ",
    "όρους πληρωμής",
  ],
  es: [
    "cualquier dato guardado en un contacto",
    "nombre",
    "empresa",
    "oficina tributaria",
    "condiciones de pago",
  ],
} as const;

describe("the notice for what a contact read sends", () => {
  it("names every field the chat can read from a contact", () => {
    expect([...CONTACT_FIELDS].sort()).toEqual([...NOTICE_COVERS].sort());
  });

  it.each([
    ["en", en],
    ["el", el],
    ["es", es],
  ] as const)(
    "says in %s that any contact detail can go to the provider",
    (lang, messages) => {
      const text = messages.settingsAi.privacy.chat;
      for (const word of WORDS[lang]) expect(text, word).toContain(word);
    },
  );
});
