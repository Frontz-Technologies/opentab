import { describe, expect, it } from "vitest";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import {
  DEMO_REASON,
  forbiddenMessage,
} from "@/components/forms/capability-error";
import { contactRefusalText } from "../app/(app)/invoices/new/sale-contact-refusal";

const t = {
  common: (k: string) => `common:${k}`,
  contacts: (k: string) => `contacts:${k}`,
  sale: (k: string) => `sale:${k}`,
};

const err = (
  code: CapabilityErrorDto["code"],
  issues?: CapabilityErrorDto["issues"],
): CapabilityErrorDto => ({
  code,
  message: "x",
  ...(issues ? { issues } : {}),
});

describe("contactRefusalText", () => {
  it("names an unreadable tax ID", () => {
    expect(
      contactRefusalText(
        err("invalid_input", [{ path: "taxId", message: "tax_id_unreadable" }]),
        t,
      ),
    ).toBe("contacts:taxIdUnreadable");
  });

  it("names a tax ID that is too long", () => {
    expect(
      contactRefusalText(
        err("invalid_input", [{ path: "taxId", message: "tax_id_too_long" }]),
        t,
      ),
    ).toBe("common:capabilityErrors.taxIdTooLong");
  });

  it("asks for a name", () => {
    expect(
      contactRefusalText(
        err("invalid_input", [
          { path: "name", message: "contact_name_required" },
        ]),
        t,
      ),
    ).toBe("common:capabilityErrors.contactNameRequired");
  });

  it("calls a bad email not valid", () => {
    expect(
      contactRefusalText(
        err("invalid_input", [{ path: "email", message: "anything" }]),
        t,
      ),
    ).toBe("sale:invalidValue");
  });

  it("calls any other refused field too long", () => {
    expect(
      contactRefusalText(
        err("invalid_input", [{ path: "phone", message: "too_long" }]),
        t,
      ),
    ).toBe("contacts:inputTooLong");
  });

  it("uses the generic text when the issue list is empty", () => {
    expect(contactRefusalText(err("invalid_input", []), t)).toBe(
      "sale:generic",
    );
    expect(contactRefusalText(err("invalid_input"), t)).toBe("sale:generic");
  });

  it("uses the generic text for a conflict", () => {
    expect(contactRefusalText(err("conflict"), t)).toBe("sale:generic");
  });

  it("uses the permission text for a refused role", () => {
    expect(forbiddenMessage(err("forbidden"), t.common)).toBe(
      "common:noPermission",
    );
    expect(contactRefusalText(err("forbidden"), t)).toBe("common:noPermission");
  });

  it("uses the demo text for the demo reason", () => {
    const error = err("forbidden", [{ path: "reason", message: DEMO_REASON }]);
    expect(contactRefusalText(error, t)).toBe("common:demoNotAvailable");
  });
});
