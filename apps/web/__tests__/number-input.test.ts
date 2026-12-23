import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  NUMBER_INVALID_MESSAGE,
  NUMBER_NOT_WHOLE_MESSAGE,
  NUMBER_OUT_OF_RANGE_MESSAGE,
  numberInput,
} from "@/lib/entities/number-input";
import { createProductSchema } from "@/lib/entities/product";

const whole = () => numberInput({ min: 0, max: 100, int: true });

describe("numberInput", () => {
  it.each([
    [101, [NUMBER_OUT_OF_RANGE_MESSAGE]],
    ["101", [NUMBER_OUT_OF_RANGE_MESSAGE]],
    [-1, [NUMBER_OUT_OF_RANGE_MESSAGE]],
    [1.5, [NUMBER_NOT_WHOLE_MESSAGE]],
    ["1.5", [NUMBER_NOT_WHOLE_MESSAGE]],
    ["abc", [NUMBER_INVALID_MESSAGE]],
    [null, [NUMBER_INVALID_MESSAGE]],
    ["", [NUMBER_INVALID_MESSAGE]],
    [false, [NUMBER_INVALID_MESSAGE]],
    [undefined, [NUMBER_INVALID_MESSAGE]],
  ])("refuses %j with its own code", (value, messages) => {
    const result = whole().safeParse(value);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message)).toEqual(messages);
  });

  it.each([50, "50", " 50 "])("accepts %j as 50", (value) => {
    const result = whole().safeParse(value);
    expect(result.data).toBe(50);
  });

  it.each([null, ""])("reads %j as no value", (value) => {
    expect(numberInput({ empty: "undefined" }).safeParse(value)).toMatchObject({
      success: true,
      data: undefined,
    });
    expect(numberInput({ empty: "null" }).safeParse(value)).toMatchObject({
      success: true,
      data: null,
    });
  });

  it.each([0, "0"])("keeps %j as 0 next to an empty value", (value) => {
    expect(numberInput({ empty: "null" }).safeParse(value).data).toBe(0);
  });

  it("shows the limits in the JSON schema", () => {
    const json = z.toJSONSchema(z.object({ a: whole() }), {
      io: "input",
      unrepresentable: "any",
    }) as any;
    expect(json.properties.a.anyOf[0]).toMatchObject({
      type: "number",
      minimum: 0,
      maximum: 100,
      multipleOf: 1,
    });
  });

  it("shows the product limits in the JSON schema", () => {
    const json = z.toJSONSchema(createProductSchema, {
      io: "input",
      unrepresentable: "any",
    }) as any;
    expect(json.properties.unitPrice.anyOf[0]).toMatchObject({ minimum: 0 });
    expect(json.properties.vatRate.anyOf[0]).toMatchObject({
      minimum: 0,
      maximum: 100,
    });
  });

  it("refuses a VAT rate over 100 with the range code", () => {
    const result = createProductSchema.safeParse({
      name: "A",
      unitPrice: "1",
      unit: "item",
      taxCategory: "standard",
      vatRate: "101",
    });
    expect(result.error?.issues.map((i) => i.message)).toEqual([
      NUMBER_OUT_OF_RANGE_MESSAGE,
    ]);
  });
});
