import { createHash, randomBytes, randomInt } from "node:crypto";

// Without I, L, O, 0, 1: no look-alikes when the password is read aloud or
// typed from a message. 31 characters, 16 of them: about 79 bits.
const PASSWORD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PASSWORD_LENGTH = 16;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** 32 random bytes as 43 base64url characters (256 bits). */
export function generateShareToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The only form of a token that is stored: SHA-256 as 64 hex characters. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 16 characters grouped as xxxx-xxxx-xxxx-xxxx. */
export function generateSharePassword(): string {
  let raw = "";
  for (let i = 0; i < PASSWORD_LENGTH; i++) {
    raw += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return raw.match(/.{4}/g)!.join("-");
}

/** True for a string shaped like a share token. Says nothing about validity. */
export function isWellFormedToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
