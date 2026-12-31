import { describe, expect, it } from "vitest";
import * as books from "@/lib/books";

describe("the public surface of lib/books", () => {
  it("keeps number allocation and the remainder split private", () => {
    for (const name of [
      "allocateNumber",
      "allocateLargestRemainder",
      // A payment is marked automatic by recordAutomaticPayment only.
      "recordPaymentWith",
    ]) {
      expect(books).not.toHaveProperty(name);
    }
  });

  it("offers the allowed actions of a stored row", () => {
    expect(books).toHaveProperty("allowedActionsFor");
  });
});
