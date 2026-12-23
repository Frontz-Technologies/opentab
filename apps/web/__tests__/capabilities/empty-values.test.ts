import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { z } from "zod";
import { registry } from "@/lib/capabilities";
import * as entities from "@/lib/entities";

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
          ? [[path + k, f] as [string, z.ZodType]]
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

function check(name: string, field: string, schema: z.ZodType) {
  const num = numberArm(schema)!;
  const [lo, hi] = [
    Math.max(num.minValue ?? -1e6, -1e6),
    Math.min(num.maxValue ?? 1e6, 1e6),
  ];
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
    fc.property(noValue, (v) => {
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
          r.success && r.data === n,
          `${name}.${field} changed ${JSON.stringify(input)} to ${JSON.stringify(r.success ? r.data : r.error.issues[0]?.message)}`,
        ).toBe(true);
      }
    }),
    RUN,
  );
}

/**
 * Old `z.coerce.number()` fields, shrink-only: a fixed field must leave this
 * list (the test below fails until it does). Never add to it.
 */
const KNOWN: Record<string, string> = {
  "createContactSchema.defaultPaymentTerms":
    "contact.ts, owned by another open PR",
  "updateContactSchema.defaultPaymentTerms":
    "contact.ts, owned by another open PR",
  "updateInvoiceNumberingSchema.digitCount":
    "invoice-sequence.ts, owned by another open PR",
};

const schemas = Object.entries(entities).filter(
  ([k, v]) => /^(create|update)\w*Schema$/.test(k) && v instanceof z.ZodType,
) as [string, z.ZodType][];

describe("empty values never become numbers", () => {
  const caps = registry.capabilities.flatMap((c) =>
    numberFields(c.input).map(([f, s]) => [c.name, f, s] as const),
  );
  const ents = schemas.flatMap(([n, s]) =>
    numberFields(s).map(([f, fs]) => [n, f, fs] as const),
  );

  it("finds number fields to check", () => {
    expect(caps.length, "capability number fields").toBeGreaterThan(0);
    expect(ents.length, "entity number fields").toBeGreaterThan(0);
  });

  it.each(caps)("capability %s field %s", (name, field, s) => {
    check(name, field, s);
  });

  it.each(ents.filter(([n, f]) => !KNOWN[`${n}.${f}`]))(
    "entity %s field %s",
    (name, field, s) => {
      check(name, field, s);
    },
  );

  it.each(Object.keys(KNOWN))("known gap %s still fails", (key) => {
    const hit = ents.find(([n, f]) => `${n}.${f}` === key);
    expect(hit, `${key} is gone: remove it from KNOWN`).toBeDefined();
    expect(
      () => check(hit![0], hit![1], hit![2]),
      `${key} is fixed: remove it from KNOWN`,
    ).toThrow();
  });
});
