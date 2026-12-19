import { describe, it, expect } from "vitest";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

// Guards the supplier clear button on /expenses/new: a missing key renders the
// literal "common.clear" and throws IntlError at runtime.
describe("common.clear locale parity", () => {
  const locales = { en, el, es };

  it.each(Object.keys(locales))("%s has a non-empty common.clear", (loc) => {
    const messages = locales[loc as keyof typeof locales];
    expect(messages.common.clear).toBeDefined();
    expect(typeof messages.common.clear).toBe("string");
    expect(messages.common.clear.trim().length).toBeGreaterThan(0);
  });
});
