import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { contacts, products } from "@opentab/db/schema";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

const HIDDEN = new Set([
  "id",
  "orgId",
  "createdAt",
  "updatedAt",
  "importIdempotencyKey",
]);
const locales = { en, el, es };

const keysOf = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === "object" ? keysOf(v, `${p}${k}.`) : [`${p}${k}`],
  );

describe("proposal field labels", () => {
  const columns = [
    ...Object.keys(getTableColumns(contacts)),
    ...Object.keys(getTableColumns(products)),
  ].filter((k) => !HIDDEN.has(k));

  it.each(Object.entries(locales))(
    "%s has a label for every column a contact or product diff can hold",
    (_name, messages) => {
      const labels = Object.keys(messages.ai.proposal.fields);
      expect(columns.filter((c) => !labels.includes(c))).toEqual([]);
    },
  );

  it.each(["el", "es"] as const)(
    "%s has the keys of en and the same placeholders",
    (l) => {
      const base = keysOf(en.ai.proposal).sort();
      expect(keysOf(locales[l].ai.proposal).sort()).toEqual(base);
      const flat = (o: object): Record<string, string> =>
        Object.fromEntries(
          keysOf(o).map((k) => [
            k,
            k.split(".").reduce((a: any, p) => a[p], o),
          ]),
        );
      const a = flat(en.ai.proposal);
      const b = flat(locales[l].ai.proposal);
      for (const k of base) {
        const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        expect(holes(b[k]), k).toEqual(holes(a[k]));
        expect(b[k], k).not.toContain("—");
      }
    },
  );

  it("every error code of the capability layer has a text", async () => {
    const { CAPABILITY_ERROR_CODES } =
      await import("@/lib/capabilities/core/errors");
    for (const code of CAPABILITY_ERROR_CODES) {
      expect(Object.keys(en.ai.proposal.errors)).toContain(code);
    }
  });

  it("has one full title per entity and operation in every language", () => {
    const expected = {
      en: [
        "Create contact",
        "Change contact",
        "Create product",
        "Change product",
        "Run an action on a record",
      ],
      el: [
        "Δημιουργία επαφής",
        "Αλλαγή επαφής",
        "Δημιουργία προϊόντος",
        "Αλλαγή προϊόντος",
        "Εκτέλεση ενέργειας σε εγγραφή",
      ],
      es: [
        "Crear contacto",
        "Cambiar contacto",
        "Crear producto",
        "Cambiar producto",
        "Ejecutar una acción en un registro",
      ],
    };
    for (const [lang, m] of Object.entries({ en, el, es })) {
      const t = m.ai.proposal.title as unknown as Record<
        string,
        Record<string, string>
      >;
      expect(
        [
          t.create.contact,
          t.update.contact,
          t.create.product,
          t.update.product,
          t.other,
        ],
        lang,
      ).toEqual(expected[lang as keyof typeof expected]);
      expect(JSON.stringify(Object.values(t)), lang).not.toContain("{entity");
    }
  });
});
