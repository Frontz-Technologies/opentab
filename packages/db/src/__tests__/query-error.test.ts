import { describe, expect, it } from "vitest";
import { cutFailedQuery, toQueryError, type QueryError } from "../query-error";

// A bare server error, as `transaction()` throws at commit or for a swallowed failure.
const server = (code: string, message: string) =>
  Object.assign(new Error(message), {
    severity: "ERROR",
    code,
    detail: "Key (name)=(Acme) already exists.",
    constraint_name: "contact_name_unique",
  });

describe("toQueryError", () => {
  it("keeps the server text only where it names no value", () => {
    const text = 'duplicate key violates "contact_name_unique"';
    const duplicate = toQueryError(server("23505", text)) as QueryError;
    expect(duplicate.message).toBe("Failed query (23505 contact_name_unique)");
    expect(duplicate.cause).toMatchObject({
      message: text,
      constraint_name: "contact_name_unique",
    });
    expect(JSON.stringify([duplicate, duplicate.cause])).not.toContain("Acme");
    const cast = toQueryError(
      server("22P02", 'invalid input: "Acme"'),
    ) as QueryError;
    expect((cast.cause as Error).message).not.toContain("Acme");
  });

  it("returns any other error and its own result as they are", () => {
    const own = new Error("Failed query: mine");
    expect(toQueryError(own)).toBe(own);
    const clean = toQueryError(server("23505", "x"));
    expect(toQueryError(clean)).toBe(clean);
  });

  it("cuts a failed query's message to its operation", () => {
    expect(
      cutFailedQuery('Failed query: update "contact" set $1\nparams: Acme'),
    ).toBe("Failed query (update contact)");
    expect(cutFailedQuery("Error: Failed query: select 1\nparams: Acme")).toBe(
      "Failed query",
    );
    expect(cutFailedQuery("Acme")).toBe("Acme");
  });
});
