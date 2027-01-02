import { describe, expect, it } from "vitest";
import {
  cleanQueryErrors,
  cutFailedQuery,
  toQueryError,
  type QueryError,
} from "../query-error";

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
      constraint: "contact_name_unique",
    });
    expect(JSON.stringify([duplicate, duplicate.cause])).not.toContain("Acme");
    const cast = toQueryError(
      server("22P02", 'invalid input: "Acme"'),
    ) as QueryError;
    expect((cast.cause as Error).message).not.toContain("Acme");
  });

  const driver = (cause: Error) =>
    toQueryError(
      Object.assign(new Error("Failed query: x", { cause }), {
        query: 'insert into "contact" values ($1)',
        params: ["Acme"],
      }),
    ) as QueryError & { cause: Error };

  it.each(["42P01", "ECONNREFUSED", "CONNECT_TIMEOUT"])(
    "keeps the text of %s",
    (code) => {
      const cause = Object.assign(new Error("text"), { code });
      expect(driver(cause).cause.message).toBe("text");
    },
  );

  it("drops the text of a Node error code, which can quote a value", () => {
    const cause = Object.assign(new TypeError("received Acme"), {
      code: "ERR_INVALID_ARG_TYPE",
    });
    expect(driver(cause).cause.message).not.toContain("Acme");
  });

  it("keeps the name of a cause without a code", () => {
    expect(driver(new RangeError("Acme")).cause.name).toBe("RangeError");
  });

  it("names the column of a missing value", () => {
    const cause = Object.assign(new Error("null value"), {
      code: "23502",
      column_name: "display_name",
    });
    expect(driver(cause).message).toBe(
      "Failed query (insert contact 23502 display_name)",
    );
  });

  it("keeps the frames of the failed query", () => {
    const raw = new Error("Failed query: x");
    raw.stack = "Error: Failed query: x\n    at here (file.ts:1:1)";
    Object.assign(raw, { query: "select 1", params: [] });
    expect((toQueryError(raw) as Error).stack).toBe(
      "QueryError: Failed query\n    at here (file.ts:1:1)",
    );
  });

  it("reads the field names of both database drivers", () => {
    const cause = Object.assign(new Error("text"), {
      code: "23505",
      constraint: "contact_name_unique",
    });
    expect(driver(cause).message).toBe(
      "Failed query (insert contact 23505 contact_name_unique)",
    );
  });

  it("works without a stack", () => {
    const raw = server("23505", "x");
    delete raw.stack;
    expect((toQueryError(raw) as Error).stack).toBe(
      "QueryError: Failed query (23505 contact_name_unique)",
    );
  });

  it("returns any other error and its own result as they are", () => {
    const own = new Error("Failed query: mine");
    expect(toQueryError(own)).toBe(own);
    expect(toQueryError("text")).toBe("text");
    const clean = toQueryError(server("23505", "x"));
    expect(toQueryError(clean)).toBe(clean);
  });

  it("cuts a failed query's message to its operation", () => {
    expect(
      cutFailedQuery('Failed query: update "contact" set $1\nparams: Acme'),
    ).toBe("Failed query (update contact)");
    expect(cutFailedQuery("Error: Failed query: select 1\nparams: Acme")).toBe(
      "Error: Failed query",
    );
    expect(
      cutFailedQuery('HTTP 500: Failed query: delete from "x"\nparams: Acme'),
    ).toBe("HTTP 500: Failed query (delete x)");
    expect(cutFailedQuery("Acme")).toBe("Acme");
  });
});

describe("cleanQueryErrors", () => {
  it("returns the result, and throws a query error clean", async () => {
    await expect(cleanQueryErrors(async () => 1)).resolves.toBe(1);
    const failing = cleanQueryErrors(() =>
      Promise.reject(server("23505", "x")),
    );
    await expect(failing).rejects.toMatchObject({ name: "QueryError" });
  });
});
