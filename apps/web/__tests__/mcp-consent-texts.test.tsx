// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { ConnectedAppsList } from "@/components/settings/connected-apps-list";

// What the app can read, in each language. Both consent texts must name all of it.
const NAMED = {
  en: {
    messages: en,
    words: [
      "invoices",
      "contacts",
      "products",
      "prices",
      "expense categories",
      "expenses",
      "VAT",
      "tax estimate",
      "sync status",
      "documents",
    ],
  },
  el: {
    messages: el,
    words: [
      "τιμολόγια",
      "επαφές",
      "προϊόντα",
      "τιμές",
      "κατηγορίες εξόδων",
      "έξοδα",
      "ΦΠΑ",
      "εκτίμηση φόρου",
      "κατάσταση συγχρονισμού",
      "έγγραφα",
    ],
  },
  es: {
    messages: es,
    words: [
      "facturas",
      "contactos",
      "productos",
      "precios",
      "categorías de gastos",
      "gastos",
      "IVA",
      "estimación de impuestos",
      "estado de sincronización",
      "documentos",
    ],
  },
} as const;

describe("consent texts name the same data", () => {
  it.each(Object.keys(NAMED) as (keyof typeof NAMED)[])(
    "%s: the read-only text and the suggest text list the same things",
    (lang) => {
      const { messages, words } = NAMED[lang];
      for (const key of ["permission", "permissionSuggest"] as const) {
        const text = messages.mcpConsent[key];
        for (const word of words)
          expect(text, `${lang} ${key}`).toContain(word);
      }
    },
  );
});

describe("connected apps list", () => {
  it("wraps the detail line at word breaks, not inside words", () => {
    render(
      <ConnectedAppsList
        apps={[
          {
            clientId: "c",
            name: "App",
            detail: "client.example.com - conectada el 1 dic 2026",
            permission: "Solo lectura",
          },
        ]}
        labels={{ empty: "", disconnect: "d", disconnecting: "d", error: "e" }}
        onDisconnect={async () => ({ ok: true })}
      />,
    );
    const cls = screen.getByText(/conectada el/).className;
    expect(cls).not.toContain("break-all");
    expect(cls).toContain("break-words");
  });
});
