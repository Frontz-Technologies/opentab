import { describe, expect, it } from "vitest";
import {
  storedErrorText,
  storedErrorsText,
  storedTransportCode,
  VAT_EXEMPTION_REQUIRED_MESSAGE,
} from "../src";

const t = (key: string) => `translated:${key}`;

describe("stored transport error", () => {
  it("translates a known code", () => {
    expect(storedTransportCode("transport:too_large")).toBe("too_large");
    expect(storedErrorText("transport:timeout", t)).toBe(
      "translated:transportTimeout",
    );
  });

  it("translates each part of a joined list", () => {
    expect(storedErrorsText("transport:network; Invalid credentials", t)).toBe(
      "translated:transportNetwork; Invalid credentials",
    );
  });

  it("keeps an unknown code and plain text as they are", () => {
    expect(storedTransportCode("transport:other")).toBeNull();
    expect(storedErrorText("transport:other", t)).toBe("transport:other");
    expect(storedErrorText("HTTP 500: myDATA API error", t)).toBe(
      "HTTP 500: myDATA API error",
    );
  });

  it("translates the 0% line without a reason message", () => {
    expect(VAT_EXEMPTION_REQUIRED_MESSAGE).toBe("vat:exemption_required");
    expect(storedErrorText(VAT_EXEMPTION_REQUIRED_MESSAGE, t)).toBe(
      "translated:vatExemptionRequired",
    );
  });
});
