import { describe, it, expect } from "vitest";
import {
  SOURCE_FILE_MAX_BYTES,
  SOURCE_RECORD_KIND,
  sourceRecordSchema,
} from "@/lib/inbox/types";
import { sourceRecord } from "./helpers/documents-fixtures";

const accepts = (overrides: Record<string, unknown>) =>
  sourceRecordSchema.safeParse({ ...sourceRecord(), ...overrides }).success;

describe("sourceRecordSchema", () => {
  it("accepts the three known kinds and nothing else", () => {
    for (const kind of Object.values(SOURCE_RECORD_KIND)) {
      expect(accepts({ kind })).toBe(true);
    }
    expect(accepts({ kind: "credit-note" })).toBe(false);
    expect(accepts({ kind: "Credit_Note" })).toBe(false);
    expect(accepts({ kind: "" })).toBe(false);
    expect(accepts({ kind: "anything" })).toBe(false);
  });

  it("limits amounts to what numeric(15,2) holds and keeps 0.00", () => {
    expect(accepts({ amount: "0.00" })).toBe(true);
    expect(accepts({ amount: "0" })).toBe(true);
    for (const field of [
      "amount",
      "withheldAmount",
      "sourceGrossAmount",
      "selfAssessedVat",
      "bookedVat",
    ]) {
      expect(accepts({ [field]: "9999999999999.99" }), field).toBe(true);
      expect(accepts({ [field]: "99999999999999.99" }), field).toBe(false);
    }
    expect(accepts({ amount: "-1.00" })).toBe(false);
    expect(accepts({ amount: "1.001" })).toBe(false);
  });

  it("rejects control characters in every string field", () => {
    const file = (name: string) => ({
      buffer: Buffer.from("x"),
      name,
      mimeType: "application/pdf",
    });
    expect(accepts({ file: file("a.pdf") })).toBe(true);
    expect(accepts({ file: file("a\0.pdf") })).toBe(false);
    expect(accepts({ file: file("a\n.pdf") })).toBe(false);
    expect(accepts({ externalRef: "M\0" })).toBe(false);
    expect(accepts({ counterpartyName: "Sup\u0007plier" })).toBe(false);
    expect(accepts({ counterpartyTaxId: "EL1\u007f" })).toBe(false);
    expect(accepts({ documentNumber: "A\r\nB" })).toBe(false);
    expect(
      accepts({
        file: { buffer: Buffer.from("x"), name: "a.pdf", mimeType: "a\0b" },
      }),
    ).toBe(false);
  });

  it("rejects an empty file and one over the size cap", () => {
    const file = (buffer: Buffer) => ({
      buffer,
      name: "a.pdf",
      mimeType: "application/pdf",
    });
    expect(SOURCE_FILE_MAX_BYTES).toBe(25 * 1024 * 1024);
    expect(accepts({ file: file(Buffer.alloc(0)) })).toBe(false);
    expect(accepts({ file: file(Buffer.alloc(SOURCE_FILE_MAX_BYTES)) })).toBe(
      true,
    );
    expect(
      accepts({ file: file(Buffer.alloc(SOURCE_FILE_MAX_BYTES + 1)) }),
    ).toBe(false);
  });

  it("rejects dates and currencies the database would refuse", () => {
    expect(accepts({ issueDate: "2026-02-31" })).toBe(false);
    expect(accepts({ issueDate: "2026-13-01" })).toBe(false);
    expect(accepts({ issueDate: "2026-02-28" })).toBe(true);
    expect(accepts({ currency: "XX1" })).toBe(false);
    expect(accepts({ currency: "eur" })).toBe(true);
  });

  it("rejects payloads that jsonb cannot store", () => {
    expect(accepts({ rawPayload: { note: "a\0b" } })).toBe(false);
    expect(accepts({ rawPayload: { big: BigInt(1) } })).toBe(false);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(accepts({ rawPayload: cyclic })).toBe(false);
    expect(accepts({ rawPayload: { ok: ["a", 1, null] } })).toBe(true);
  });

  it("rejects a lone surrogate in text fields and the file name", () => {
    const lone = "ab\ud83d";
    expect(accepts({ counterpartyName: lone })).toBe(false);
    expect(accepts({ documentNumber: lone })).toBe(false);
    expect(accepts({ externalRef: "\ude00x" })).toBe(false);
    expect(
      accepts({
        file: {
          buffer: Buffer.from("x"),
          name: `${lone}.pdf`,
          mimeType: "application/pdf",
        },
      }),
    ).toBe(false);
    expect(accepts({ counterpartyName: "Café 😀" })).toBe(true);
  });

  it("rejects a lone surrogate in a payload value or key, at any depth", () => {
    expect(accepts({ rawPayload: { note: "x\ud83d" } })).toBe(false);
    expect(accepts({ rawPayload: { ["k\ude00"]: "x" } })).toBe(false);
    expect(accepts({ rawPayload: { a: [{ b: ["\ud83d"] }] } })).toBe(false);
    expect(accepts({ rawPayload: { note: "ok 😀" } })).toBe(true);
  });
});
