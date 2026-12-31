import { describe, it, expect } from "vitest";
import { autoMap } from "../../lib/import/core/mapper";

const aliases = {
  email: ["email", "e-mail"],
  firstName: ["first name", "first_name"],
  lastName: ["last name", "last_name"],
};

describe("autoMap", () => {
  it("auto-detects mappings via the alias table", () => {
    const result = autoMap(["First Name", "Last Name", "EMAIL"], aliases);
    expect(result).toEqual({
      "First Name": "firstName",
      "Last Name": "lastName",
      EMAIL: "email",
    });
  });

  it("leaves unknown headers as null (user must map or skip)", () => {
    const result = autoMap(["EMAIL", "phone"], aliases);
    expect(result).toEqual({ EMAIL: "email", phone: null });
  });
});
