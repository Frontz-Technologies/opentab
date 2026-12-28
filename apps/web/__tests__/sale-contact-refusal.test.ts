import { describe, expect, it } from "vitest";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import {
  DEMO_REASON,
  forbiddenMessage,
} from "@/components/forms/capability-error";
import { contactRefusal } from "../app/(app)/invoices/new/sale-contact-refusal";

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

describe("contactRefusal", () => {
  it("names an unreadable tax ID", () => {
    expect(
      contactRefusal(
        err("invalid_input", [
          { path: "vatNumber", message: "tax_id_unreadable" },
        ]),
        t,
      ),
    ).toEqual({
      text: "contacts:taxIdUnreadable",
      field: "vatNumber",
    });
  });

  it("names a tax ID that is too long", () => {
    expect(
      contactRefusal(
        err("invalid_input", [
          { path: "vatNumber", message: "tax_id_too_long" },
        ]),
        t,
      ),
    ).toEqual({
      text: "common:capabilityErrors.taxIdTooLong",
      field: "vatNumber",
    });
  });

  it("asks for a name", () => {
    expect(
      contactRefusal(
        err("invalid_input", [
          { path: "company", message: "contact_name_required" },
        ]),
        t,
      ),
    ).toEqual({
      text: "common:capabilityErrors.contactNameRequired",
      field: "company",
    });
  });

  it("calls a bad email not valid", () => {
    expect(
      contactRefusal(
        err("invalid_input", [{ path: "email", message: "anything" }]),
        t,
      ),
    ).toEqual({ text: "sale:invalidValue", field: "email" });
  });

  it("names an address line too long", () => {
    expect(
      contactRefusal(
        err("invalid_input", [{ path: "addressLine1", message: "too_long" }]),
        t,
      ),
    ).toEqual({ text: "contacts:inputTooLong", field: "addressLine1" });
  });

  it("calls any other refused field too long", () => {
    expect(
      contactRefusal(
        err("invalid_input", [{ path: "phone", message: "too_long" }]),
        t,
      ),
    ).toEqual({ text: "contacts:inputTooLong" });
  });

  it("uses the generic text when the issue list is empty", () => {
    expect(contactRefusal(err("invalid_input", []), t)).toEqual({
      text: "sale:generic",
    });
    expect(contactRefusal(err("invalid_input"), t)).toEqual({
      text: "sale:generic",
    });
  });

  it("uses the generic text for a conflict", () => {
    expect(contactRefusal(err("conflict"), t)).toEqual({
      text: "sale:generic",
    });
  });

  it("uses the permission text for a refused role", () => {
    expect(forbiddenMessage(err("forbidden"), t.common)).toBe(
      "common:noPermission",
    );
    expect(contactRefusal(err("forbidden"), t)).toEqual({
      text: "common:noPermission",
    });
  });

  it("uses the demo text for the demo reason", () => {
    const error = err("forbidden", [{ path: "reason", message: DEMO_REASON }]);
    expect(contactRefusal(error, t)).toEqual({
      text: "common:demoNotAvailable",
    });
  });
});
