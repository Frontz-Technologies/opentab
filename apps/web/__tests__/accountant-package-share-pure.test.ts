import { describe, it, expect } from "vitest";
import { hashShareToken, isWellFormedToken } from "@/lib/accountant-package";
import {
  generateSharePassword,
  generateShareToken,
} from "@/lib/accountant-package/share-secrets";

describe("share secrets", () => {
  it("makes a 43 character base64url token, unique each time", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateShareToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(isWellFormedToken(token)).toBe(true);
    }
  });

  it("hashes a token to 64 hex characters, stable", () => {
    const hash = hashShareToken("A".repeat(43));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashShareToken("A".repeat(43))).toBe(hash);
    expect(hashShareToken("B".repeat(43))).not.toBe(hash);
  });

  it("makes a grouped password of 16 characters without look-alikes", () => {
    for (let i = 0; i < 200; i++) {
      const password = generateSharePassword();
      expect(password).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
      expect(password).not.toMatch(/[ILO01]/);
    }
  });

  it("makes unique passwords that use the whole 31 character set", () => {
    const passwords = Array.from({ length: 400 }, generateSharePassword);
    expect(new Set(passwords).size).toBe(400);
    const used = new Set(passwords.join("").replaceAll("-", ""));
    expect(used.size).toBe(31);
  });

  it.each(["", "short", "A".repeat(42), "A".repeat(44), `${"A".repeat(42)}.`])(
    "rejects the malformed token %j",
    (value) => {
      expect(isWellFormedToken(value)).toBe(false);
    },
  );
});
