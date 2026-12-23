import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeError } from "@/lib/logging";

// The driver lives in packages/db; apps/web does not depend on it.
const requireFromDb = createRequire(
  path.resolve(__dirname, "../../../../packages/db/package.json"),
);
const postgres = requireFromDb("postgres") as {
  PostgresError: new (fields: Record<string, unknown>) => Error;
};

describe("describeError with a postgres.js error", () => {
  const fields = {
    message: "new row violates check constraint with params: Acme Ltd",
    code: "23514",
    constraint_name: "invoice_item_tax_rate_check",
  };

  it("names the SQLSTATE and the constraint, never the message", () => {
    const err = new postgres.PostgresError(fields);
    expect(describeError(err)).toBe("23514 invoice_item_tax_rate_check");
  });

  it("finds them on the cause of a wrapped error", () => {
    const wrapped = new Error("Failed query: ...", {
      cause: new postgres.PostgresError(fields),
    });
    expect(describeError(wrapped)).toBe("23514 invoice_item_tax_rate_check");
  });
});
