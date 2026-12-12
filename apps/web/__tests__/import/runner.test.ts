import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { z } from "zod";
import { organisations, contacts } from "@opentab/db/schema";
import { runImport } from "../../lib/import/core/runner";
import type { ImporterDescriptor } from "../../lib/import/core/types";

interface ContactInput extends Record<string, unknown> {
  displayName: string;
  email?: string;
}

const descriptor: ImporterDescriptor<ContactInput> = {
  entityKey: "contacts",
  label: "Contacts",
  fields: [
    { name: "displayName", required: true, type: "string" },
    { name: "email", required: false, type: "string" },
  ],
  aliases: { displayName: ["name"], email: ["email"] },
  rowSchema: z.object({
    displayName: z.string().min(1),
    email: z.string().email().optional(),
  }),
  idempotencyKeyParts: (row, orgId) => [
    orgId,
    (row.email ?? row.displayName).toLowerCase(),
  ],
};

const REFUSED = "row refused";

describe("runImport", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    const [org] = await db
      .insert(organisations)
      .values({ name: "Test", slug: "t-runner", countryCode: "GR" })
      .returning();
    orgId = org.id;
  });

  afterAll(async () => teardown());

  it("inserts ok rows + returns counters", async () => {
    const result = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "ok",
          rowNumber: 2,
          data: { displayName: "Ada", email: "ada@x.io" },
          idempotencyKey: "k-ada",
        },
        {
          kind: "ok",
          rowNumber: 3,
          data: { displayName: "Grace", email: "grace@x.io" },
          idempotencyKey: "k-grace",
        },
      ],
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({
        orgId,
        displayName: row.displayName,
        email: row.email ?? null,
      }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(result.created).toBe(2);
    expect(result.skippedDup).toBe(0);
    expect(result.failed).toBe(0);
  });

  it("skips rows whose idempotency key already exists (ON CONFLICT)", async () => {
    const first = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "ok",
          rowNumber: 2,
          data: { displayName: "Linus" },
          idempotencyKey: "k-linus",
        },
      ],
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(first.created).toBe(1);

    const second = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "ok",
          rowNumber: 2,
          data: { displayName: "Linus" },
          idempotencyKey: "k-linus",
        },
      ],
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(second.created).toBe(0);
    expect(second.skippedDup).toBe(1);
  });

  it("respects skippedByUser set", async () => {
    const result = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "ok",
          rowNumber: 2,
          data: { displayName: "Skip Me" },
          idempotencyKey: "k-skip",
        },
      ],
      skippedByUser: new Set([2]),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(result.created).toBe(0);
    expect(result.skippedByUser).toBe(1);
  });

  it("emits an error CSV when there are blocked rows", async () => {
    const result = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "blocked",
          rowNumber: 5,
          raw: { displayName: "", email: "x" },
          messages: ["displayName: required", "email: invalid"],
        },
      ],
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(result.failed).toBe(1);
    expect(result.errorCsv).not.toBeNull();
    expect(result.errorCsv).toContain("row_number");
    expect(result.errorCsv).toContain("5");
    expect(result.errorCsv).toContain("displayName: required");
  });

  // The error CSV echoes the user's own input back to them; cell
  // values starting with =/+/-/@/\t/\r need an apostrophe prefix or
  // Excel/Sheets/Numbers will execute them as formulas on open. Same
  // OWASP guard pattern as lib/activities/csv.ts.
  it("guards error-CSV cells against CSV-injection (apostrophe prefix on =, +, -, @, \\t, \\r)", async () => {
    const result = await runImport({
      orgId,
      descriptor,
      rows: [
        {
          kind: "blocked",
          rowNumber: 7,
          raw: { displayName: "=cmd|/c calc!A0", email: "+1555..." },
          messages: ["displayName: invalid"],
        },
      ],
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });
    expect(result.errorCsv).not.toBeNull();
    // Both cells must carry the apostrophe prefix. Neither contains a
    // CSV-special char (`,`, `"`, `\n`, `\r`) so they're not quoted —
    // bare prefix is the rendered form.
    expect(result.errorCsv).toContain("'=cmd|/c calc!A0");
    expect(result.errorCsv).toContain("'+1555...");
  });

  // displayName is varchar(255): an overlong value makes the batch insert throw.
  const okRow = (rowNumber: number, name: string, key: string) => ({
    kind: "ok" as const,
    rowNumber,
    data: { displayName: name },
    idempotencyKey: key,
  });
  const runRows = (rows: ReturnType<typeof okRow>[]) =>
    runImport({
      orgId,
      descriptor,
      rows,
      skippedByUser: new Set(),
      table: contacts,
      buildInsert: (row) => ({ orgId, displayName: row.displayName }),
      rowRefusedMessage: REFUSED,
      dbInstance: db,
    });

  it("imports the other rows when the database refuses one", async () => {
    const result = await runRows([
      okRow(2, "Retry A", "k-retry-a"),
      okRow(3, "x".repeat(300), "k-retry-bad"),
      okRow(4, "Retry C", "k-retry-c"),
    ]);
    expect(result.created).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.skippedDup).toBe(0);
    const lines = result.errorCsv!.split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(`3,${REFUSED}`);
    // Nothing from the database error reaches the user text.
    expect(result.errorCsv).not.toMatch(/varchar|value too long|character/i);
  });

  it("is safe to rerun: saved rows count as duplicates, the bad row fails again", async () => {
    const rows = [
      okRow(2, "Rerun A", "k-rerun-a"),
      okRow(3, "y".repeat(300), "k-rerun-bad"),
    ];
    const first = await runRows(rows);
    expect(first.created).toBe(1);
    expect(first.failed).toBe(1);
    const second = await runRows(rows);
    expect(second.created).toBe(0);
    expect(second.skippedDup).toBe(1);
    expect(second.failed).toBe(1);
  });

  it("imports a clean batch with no error CSV", async () => {
    const result = await runRows([
      okRow(2, "Clean A", "k-clean-a"),
      okRow(3, "Clean B", "k-clean-b"),
    ]);
    expect(result.created).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.errorCsv).toBeNull();
  });

  it("refuses every row of a document whose first row is refused (no header, no lines)", async () => {
    const result = await runRows([
      okRow(2, "z".repeat(300), "k-doc"),
      okRow(3, "Doc Line", "k-doc"),
      okRow(4, "Other", "k-other"),
    ]);
    expect(result.created).toBe(1);
    expect(result.failed).toBe(2);
    const lines = result.errorCsv!.split("\r\n");
    expect(lines.slice(1)).toEqual([`2,${REFUSED}`, `3,${REFUSED}`]);
  });

  it("rethrows an error that is not a data or constraint error", async () => {
    const failingDb = {
      insert: () => {
        throw new Error("connection terminated");
      },
    };
    await expect(
      runImport({
        orgId,
        descriptor,
        rows: [okRow(2, "Net", "k-net")],
        skippedByUser: new Set(),
        table: contacts,
        buildInsert: (row) => ({ orgId, displayName: row.displayName }),
        rowRefusedMessage: REFUSED,
        dbInstance: failingDb as never,
      }),
    ).rejects.toThrow("connection terminated");
  });
});
