import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { products } from "@opentab/db/schema";
import { KINDS } from "@/lib/books";
import { createExecutor, registry } from "@/lib/capabilities";
import * as entities from "@/lib/entities";
import { readDecimal } from "@/lib/entities/number-input";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

type Def = { type: string; [k: string]: unknown };
const def = (s: z.ZodType) => (s as unknown as { _zod: { def: Def } })._zod.def;
const kids = (s: z.ZodType): z.ZodType[] => {
  const d = def(s);
  if (d.type === "union") return d.options as z.ZodType[];
  if (d.type === "intersection") return [d.left, d.right] as z.ZodType[];
  if (d.type === "pipe") return [d.in, d.out] as z.ZodType[];
  if (d.type === "array") return [d.element as z.ZodType];
  if (d.type === "object") return Object.values(d.shape as object);
  return d.innerType ? [d.innerType as z.ZodType] : [];
};

/** The number schema a field reads through, if it takes numbers at all. */
function numberArm(s: z.ZodType): z.ZodNumber | undefined {
  if (def(s).type === "number") return s as z.ZodNumber;
  if (def(s).type === "object") return undefined;
  return kids(s).map(numberArm).find(Boolean);
}

/** True when the field reads text or coerces, as every form field does. */
const takesText = (s: z.ZodType): boolean =>
  def(s).type === "string" || !!def(s).coerce || kids(s).some(takesText);

/** Every field that takes a number: [path, the field's own schema]. */
function numberFields(s: z.ZodType, path = ""): [string, z.ZodType][] {
  const d = def(s);
  if (d.type === "object")
    return Object.entries(d.shape as Record<string, z.ZodType>).flatMap(
      ([k, f]) =>
        numberArm(f)
          ? // A list of numbers: each entry is the number that is read.
            [[path + k, (def(f).element ?? f) as z.ZodType]]
          : numberFields(f, `${path}${k}.`),
    );
  const sub = d.type === "array" ? `${path.replace(/\.$/, "")}[].` : path;
  return kids(s).flatMap((k) => numberFields(k, sub));
}

const RUN = { numRuns: 25 };
const blank = fc
  .array(fc.constantFrom(" ", "\t", "\n"), { minLength: 1 })
  .map((a) => a.join(""));
const text = fc.string().filter((t) => Number.isNaN(Number(t)));
const FIXED: unknown[] = [null, "", false, true, [], [5], {}];
const noValue = fc.oneof(fc.constantFrom(...FIXED), blank, text);
/** A decimal field also reads "1,5" or "€5": only text it cannot read is no value. */
const noDecimal = fc.oneof(
  fc.constantFrom(...FIXED),
  blank,
  text.filter((t) => readDecimal(t, 4) === null),
);

/**
 * Numbers a field must take whatever its extra rules (a refinement the
 * minimum and maximum do not show, such as "not in the future"). A field
 * whose rule narrows the range below its limits must be listed here, so the
 * generator below cannot end up with nothing to draw.
 */
const GOOD: Record<string, number[]> = {
  businessStartYear: [1900, 2000],
  // A rate is at most 100.
  taxRate: [0, 6, 24],
  rate: [0, 6, 24],
};

/** The top of the accepted range: bisects when the whole field refuses `hi`. */
function topAccepted(schema: z.ZodType, lo: number, hi: number): number {
  if (schema.safeParse(hi).success || !schema.safeParse(lo).success) return hi;
  let [ok, bad] = [Math.ceil(lo), Math.floor(hi)];
  while (bad - ok > 1) {
    const mid = Math.floor((ok + bad) / 2);
    if (schema.safeParse(mid).success) ok = mid;
    else bad = mid;
  }
  return ok;
}

function expectNoEmptyValue(name: string, field: string, schema: z.ZodType) {
  const num = numberArm(schema)!;
  // A decimal field (price, rate, quantity) gives its number back as text.
  const dec = ZERO[field] === "decimal";
  const want = (n: number) => (dec ? String(n) : n);
  const lo = dec ? 0 : Math.max(num.minValue ?? -1e6, -1e6);
  const limit = Math.min(num.maxValue ?? 1e6, 1e6);
  const hi = topAccepted(schema, lo, limit);
  const good = GOOD[field.replace(/^.*\./, "")] ?? [];
  expect(
    hi === limit || good.length > 0,
    `${name}.${field} has a rule beyond its limits (it refuses ${limit}); add GOOD entry in empty-values.test.ts: ${JSON.stringify(field)}: [a number it accepts],`,
  ).toBe(true);
  for (const n of good)
    for (const input of takesText(schema) ? [n, String(n)] : [n]) {
      const r = schema.safeParse(input);
      expect(
        r.success && r.data === want(n),
        `${name}.${field} refused or changed the good value ${JSON.stringify(input)}`,
      ).toBe(true);
    }
  const valid = fc
    .oneof(
      fc.constantFrom(0, lo, hi),
      fc.integer({ min: Math.ceil(lo), max: Math.floor(hi) }),
      fc
        .integer({ min: Math.ceil(lo * 100), max: Math.floor(hi * 100) })
        .map((n) => n / 100),
    )
    .filter((n) => num.safeParse(n).success);
  fc.assert(
    fc.property(dec ? noDecimal : noValue, (v) => {
      const r = schema.safeParse(v);
      expect(
        !r.success || r.data == null,
        `${name}.${field} turned ${JSON.stringify(v)} into ${JSON.stringify(r.success && r.data)}`,
      ).toBe(true);
    }),
    // Every fixed value runs each time, not only when the generator draws it.
    { ...RUN, examples: FIXED.map((v) => [v]) },
  );
  fc.assert(
    fc.property(valid, (n) => {
      // A plain `z.number()` has extra rules the limits do not show and
      // refuses text: only a field that reads text must take every number.
      const text = takesText(schema);
      for (const input of text ? [n, String(n)] : [n]) {
        if (!text && !schema.safeParse(n).success) return;
        const r = schema.safeParse(input);
        expect(
          r.success && r.data === want(n),
          `${name}.${field} changed ${JSON.stringify(input)} to ${JSON.stringify(r.success ? r.data : r.error.issues[0]?.message)}`,
        ).toBe(true);
      }
    }),
    RUN,
  );
}

const schemas = Object.entries(entities).filter(
  ([k, v]) => /^(create|update)\w*Schema$/.test(k) && v instanceof z.ZodType,
) as [string, z.ZodType][];

const UUID = "11111111-1111-4111-8111-111111111111";
const LINE = {
  sortOrder: 0,
  name: "Work",
  quantity: "1",
  unitPrice: "1.00",
  taxRate: "0",
};
const INVOICE = {
  contactId: UUID,
  issueDate: "2026-01-02",
  contactName: "Acme",
  items: [LINE],
};
const EXPENSE = { categoryId: "c", expenseDate: "2026-01-02", items: [LINE] };
const CONTACT = { type: "client", classification: "business", company: "A" };
const PRODUCT = {
  name: "Work",
  unitPrice: "1",
  unitCode: "HUR",
  categoryCode: "S",
};

/*
 * Three lists below (BASES, DEFAULTS, ZERO) and GOOD above name every number
 * field on purpose. When a new capability or schema adds one, a failing test
 * prints the exact entry to add, and where.
 */

/**
 * A payload each root accepts, as a form sends it. A root that parses `{}`
 * needs none; a new root that does not fails the base check and is added here.
 */
const MAILBOX = {
  preset: "gmail",
  host: "imap.example.com",
  port: 993,
  security: "tls",
  username: "a@example.com",
};
const BASES: Record<string, unknown> = {
  ...Object.fromEntries(KINDS.map((k) => [`get_${k}`, { id: UUID }])),
  save_mailbox: MAILBOX,
  claim_file: {
    sha256: "a".repeat(64),
    size: 1,
    mime: "application/pdf",
    name: "bill.pdf",
  },
  mark_mydata_imported_paid: { date: "2026-01-02", count: 1, total: "1.00" },
  import_records: {
    entityKey: "contacts",
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: {},
    skippedByUser: [],
    createContacts: false,
    pricesIncludeTax: false,
    numberFormat: "us",
  },
  preview_import_contacts: {
    entityKey: "invoices",
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: {},
    skippedByUser: [],
    createContacts: false,
    pricesIncludeTax: false,
    numberFormat: "us",
  },
  get_mydata_batch_invoices: { batchId: UUID, page: 1 },
  test_mailbox_connection: {
    host: "imap.example.com",
    port: 993,
    security: "tls",
    username: "a@example.com",
  },
  createQuoteSchema: INVOICE,
  updateQuoteSchema: INVOICE,
  createExpenseSchema: EXPENSE,
  updateExpenseSchema: EXPENSE,
  createExpenseFormSchema: { ...EXPENSE, attemptId: UUID },
  createContactSchema: CONTACT,
  create_contact: CONTACT,
  createProductSchema: PRODUCT,
  create_product: PRODUCT,
  createAccountantShareSchema: { packageId: UUID, expiryDays: 7 },
  create_accountant_share_link: { packageId: UUID, expiryDays: 7 },
};

/**
 * The defaults a create or read input fills on purpose, with the value each
 * must give when the key is missing. An update never fills one: a missing key
 * is "keep what is stored". A new default has to be added here.
 */
const DEFAULTS: Record<string, number> = {
  "save_mailbox.maxAgeDays": 60,
  "createAccountantShareSchema.maxDownloads": 5,
  "create_accountant_share_link.maxDownloads": 5,
  "list_top_clients.limit": 10,
  "get_expense_breakdown.limit": 10,
  "list_unpaid_invoices.limit": 20,
  "list_unpaid_invoices.offset": 0,
  "list_expense_exceptions.limit": 25,
  "list_expense_exceptions.offset": 0,
  "search_documents.limit": 20,
  "list_proposals.limit": 50,
};

type Root = {
  name: string;
  schema: z.ZodType;
  update: boolean;
  field: string;
  fieldSchema: z.ZodType;
};
const roots: Root[] = [
  ...registry.capabilities.map((c) => ({
    name: c.name,
    schema: c.input as z.ZodType,
    update: c.name.startsWith("update_"),
  })),
  ...schemas.map(([name, schema]) => ({
    name,
    schema,
    update: name.startsWith("update"),
  })),
].flatMap((r) =>
  numberFields(r.schema).map(([field, fieldSchema]) => ({
    ...r,
    field,
    fieldSchema,
  })),
);

const baseFor = (r: Root) => ({
  ...(r.update && !r.name.endsWith("Schema") ? { id: UUID } : {}),
  ...((BASES[r.name] as object | undefined) ?? {}),
});

/** Removes `path` ("items[].sortOrder") from every object it names. */
function drop(node: unknown, path: string[], asUndefined: boolean): void {
  const [head, ...rest] = path;
  const key = head.replace("[]", "");
  const obj = node as Record<string, unknown>;
  if (!rest.length) {
    if (asUndefined) obj[key] = undefined;
    else delete obj[key];
    return;
  }
  const child = obj[key];
  for (const c of head.endsWith("[]") ? (child as unknown[]) : [child])
    drop(c, rest, asUndefined);
}

/** What `path` holds in parsed output, one entry per object it names. */
function valuesAt(node: unknown, path: string[]): unknown[] {
  if (node == null || typeof node !== "object") return [undefined];
  const [head, ...rest] = path;
  const child = (node as Record<string, unknown>)[head.replace("[]", "")];
  if (!rest.length) return [child];
  return (head.endsWith("[]") ? ((child as unknown[]) ?? []) : [child]).flatMap(
    (c) => valuesAt(c, rest),
  );
}

/** Parses the root's base payload with the field left out (or set undefined). */
function parseWithout(r: Root, asUndefined: boolean) {
  const path = r.field.split(".");
  const payload = structuredClone(baseFor(r));
  const base = r.schema.safeParse(payload);
  expect(
    base.success,
    `${r.name}: the base payload is refused (${!base.success && JSON.stringify(base.error.issues[0])}); add to BASES in empty-values.test.ts: ${JSON.stringify(r.name)}: { a payload it accepts },`,
  ).toBe(true);
  drop(payload, path, asUndefined);
  const res = r.schema.safeParse(payload);
  return { res, values: res.success ? valuesAt(res.data, path) : [] };
}

describe("empty values never become numbers", () => {
  it("finds number fields to check", () => {
    expect(roots.length, "number fields").toBeGreaterThan(0);
    expect(
      roots.some((r) => r.update),
      "update fields",
    ).toBe(true);
  });

  it.each(roots.map((r) => [r.name, r.field, r] as const))(
    "%s field %s takes no empty value",
    (_n, _f, r) => expectNoEmptyValue(r.name, r.field, r.fieldSchema),
  );
});

describe("a missing number key stays missing", () => {
  const cases = roots.map((r) => [r.name, r.field, r] as const);

  it.each(cases)("%s field %s", (_n, _f, r) => {
    for (const asUndefined of [false, true]) {
      const { res, values } = parseWithout(r, asUndefined);
      const last = r.field.split(".").pop()!.replace("[]", "");
      // A required field is refused, and for this field, not another.
      const refusedHere =
        res.success || res.error.issues.some((i) => i.path.includes(last));
      expect(
        refusedHere,
        `${r.name}.${r.field} refused for another reason: ${res.success ? "" : JSON.stringify(res.error.issues[0])}`,
      ).toBe(true);
      if (!res.success) continue;
      const want = r.update ? undefined : DEFAULTS[`${r.name}.${r.field}`];
      for (const v of values)
        expect(
          v,
          r.update
            ? `${r.name}.${r.field} gave ${JSON.stringify(v)} for a missing key (an update keeps the stored value)`
            : `${r.name}.${r.field} gave ${JSON.stringify(v)} for a missing key; if that default is meant, add to DEFAULTS in empty-values.test.ts: ${JSON.stringify(`${r.name}.${r.field}`)}: ${JSON.stringify(v)},`,
        ).toBe(want);
    }
  });

  it("lists no default that no field has", () => {
    for (const [key, value] of Object.entries(DEFAULTS)) {
      const r = roots.find((x) => `${x.name}.${x.field}` === key);
      expect(r, `${key} is not a number field`).toBeDefined();
      expect(r!.update, `${key} is an update field`).toBe(false);
      expect(parseWithout(r!, false).values, key).toEqual([value]);
    }
  });
});

/**
 * Whether a field takes zero. "ok" keeps 0 and "0"; "decimal" keeps them as
 * the text "0"; a number is the declared
 * minimum that refuses it; "list" refuses it because the value is not on an
 * allow-list. A new number field has to be added here.
 */
const ZERO: Record<string, "ok" | "decimal" | "list" | number> = {
  // Row numbers of a file: the first data row is 2.
  afterRow: 2,
  skippedByUser: 2,
  defaultPaymentTerms: "ok",
  unitPrice: "decimal",
  rate: "decimal",
  offset: "ok",
  digitCount: 3,
  port: 1,
  size: 1,
  page: 1,
  count: 1,
  maxAgeDays: 1,
  businessStartYear: 1900,
  fiscalYearStart: 1,
  limit: 1,
  maxDownloads: 1,
  expiryDays: "list",
};

describe("zero is a real number", () => {
  it("lists every number field", () => {
    const names = [...new Set(roots.map((r) => r.field))].sort();
    const missing = names.filter((n) => !(n in ZERO));
    expect(
      missing,
      `add to ZERO in empty-values.test.ts: ${missing.map((n) => `${JSON.stringify(n)}: "ok" | <declared minimum> | "list",`).join(" ")}`,
    ).toEqual([]);
    expect(
      Object.keys(ZERO).filter((n) => !names.includes(n)),
      "ZERO names a field that no longer exists",
    ).toEqual([]);
  });

  it.each(roots.map((r) => [r.name, r.field, r] as const))(
    "%s field %s",
    (_n, _f, r) => {
      const want = ZERO[r.field];
      const num = numberArm(r.fieldSchema)!;
      const inputs = takesText(r.fieldSchema) ? [0, "0"] : [0];
      for (const input of inputs) {
        const res = r.fieldSchema.safeParse(input);
        if (want === "ok" || want === "decimal") {
          expect(
            res.success && res.data === (want === "ok" ? 0 : "0"),
            `${r.name}.${r.field} changed ${JSON.stringify(input)} to ${JSON.stringify(res.success ? res.data : res.error.issues[0]?.message)}`,
          ).toBe(true);
        } else {
          expect(res.success, `${r.name}.${r.field} took ${input}`).toBe(false);
        }
      }
      if (typeof want === "number") {
        expect(num.minValue, `${r.name}.${r.field} minimum`).toBe(want);
        expect(r.fieldSchema.safeParse(want).success).toBe(true);
      }
      if (want === "list") {
        expect(num.minValue ?? -Infinity, `${r.name}.${r.field}`).toBe(
          -Infinity,
        );
      }
    },
  );
});

describe("VAT rate: missing, cleared and zero differ", () => {
  const execute = createExecutor(registry);
  let db: Db;
  let teardown: () => Promise<void>;
  beforeAll(async () => {
    ({ db, teardown } = await setupDb());
    setSharedDb(db);
  });
  afterAll(() => teardown());

  const MISSING = Symbol("missing");
  // [label, what the form or agent sends, what the update parses to, the
  // column after an update of a product that stored 24.00, the column after
  // a create]. Missing keeps, null and "" clear to NULL, 0 stores 0.00.
  const rows = [
    ["missing", MISSING, undefined, "24.0000", null],
    ["null", null, null, null, null],
    ["empty", "", null, null, null],
    ["zero", 0, "0", "0.0000", "0.0000"],
    ["zero text", "0", "0", "0.0000", "0.0000"],
  ] as const;

  const stored = async (id: string) =>
    (await db.select().from(products).where(eq(products.id, id)))[0].rate;

  it.each(rows)("%s", async (_l, sent, parsed, afterUpdate, afterCreate) => {
    const patch = sent === MISSING ? {} : { rate: sent };
    const p = entities.updateProductSchema.parse({ name: "N", ...patch });
    expect(p.rate, "update parse").toBe(parsed);

    const [seed] = await db
      .insert(products)
      .values({
        orgId: ORG,
        name: "Seed",
        unitPrice: "10.00",
        unitCode: "HUR",
        rate: "24.00",
      })
      .returning();
    // A rate of 0 goes with a category that has no VAT.
    const zero = afterCreate !== null && { categoryCode: "Z" };
    const up = await execute(
      "update_product",
      { id: seed.id, name: "Renamed", ...patch, ...zero },
      ctxFor(db),
    );
    expect(up.ok).toBe(true);
    expect(await stored(seed.id), "after update").toBe(afterUpdate);

    const made = await execute(
      "create_product",
      { ...PRODUCT, ...patch, ...zero },
      ctxFor(db),
    );
    expect(made.ok).toBe(true);
    expect(
      await stored((made as { data: { id: string } }).data.id),
      "after create",
    ).toBe(afterCreate);
  });

  it("missing, cleared and zero are three different results", () => {
    const after = (i: 3 | 4) => new Set(rows.map((r) => r[i]));
    expect(after(3).size, "update results").toBe(3);
    expect(after(4).size, "create results").toBe(2);
  });
});
