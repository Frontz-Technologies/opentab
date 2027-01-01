import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { products } from "@opentab/db/schema";
import {
  createProductSchema,
  RATE_CATEGORY_MESSAGE,
  rateFitsCategory,
  updateProductSchema,
} from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";
import type { HandlerContext } from "../core/context";
import type { Facts } from "../core/diff";
import { getProduct, searchProducts } from "./product-read";
import { isoDate, nullableText } from "./output";

const productEntity = defineEntity({
  name: "product",
  title: "Product",
  description: "A product or service that can go on a document.",
  singleton: false,
});

const productOutput = z.object({
  id: z.uuid(),
  orgId: z.uuid(),
  name: z.string(),
  description: nullableText,
  unitPrice: z.string(),
  unitCode: z.string(),
  categoryCode: z.string(),
  rate: nullableText,
  active: z.boolean(),
  createdAt: isoDate,
  updatedAt: isoDate,
});

const HIDDEN = new Set(["id", "orgId", "createdAt", "updatedAt"]);

/** The product as the user sees it, read from the database and locked. */
async function productFacts(
  ctx: HandlerContext,
  id: string | undefined,
): Promise<Facts> {
  if (!id) return {};
  const [row] = await ctx.db
    .select()
    .from(products)
    .where(and(eq(products.id, id), eq(products.orgId, ctx.principal.orgId)))
    .for("update");
  if (!row) return {};
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => !HIDDEN.has(k)),
  ) as Facts;
}

type ProductFields = z.output<typeof createProductSchema>;
type ProductPatch = z.output<typeof updateProductSchema>;

/** The columns a form edits, from the checked fields. */
function columnsFor(data: ProductFields) {
  return {
    name: data.name,
    description: data.description || null,
    unitPrice: data.unitPrice,
    unitCode: data.unitCode,
    categoryCode: data.categoryCode,
    rate: data.rate ?? null,
    active: data.active,
  };
}

/** Only the columns the caller sent: drizzle leaves an undefined value out of `set`. */
function patchFor(data: ProductPatch) {
  return {
    name: data.name,
    description:
      data.description === undefined ? undefined : data.description || null,
    unitPrice: data.unitPrice,
    unitCode: data.unitCode,
    categoryCode: data.categoryCode,
    rate: data.rate,
    active: data.active,
  };
}

/** A patch is checked with the stored values it leaves alone. */
async function checkRateFits(
  ctx: HandlerContext,
  id: string,
  patch: ProductPatch,
) {
  const stored = await productFacts(ctx, id);
  if (!("categoryCode" in stored)) return;
  const rate = patch.rate === undefined ? stored.rate : patch.rate;
  const category = patch.categoryCode ?? stored.categoryCode;
  if (rateFitsCategory(String(category), rate as string | null)) return;
  throw new CapabilityError(
    "invalid_input",
    "A taxable product needs a rate above 0 or none; the others take 0 or none.",
    { issues: [{ path: "rate", message: RATE_CATEGORY_MESSAGE }] },
  );
}

const createProduct = defineCapability({
  name: "create_product",
  entity: "product",
  operation: "create",
  effect: "write",
  title: "Create product",
  description: "Creates a product or service.",
  input: createProductSchema,
  output: productOutput,
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  revalidate: () => ["/products"],
  facts: (ctx, _input, output) => productFacts(ctx, output?.id),
  handler: async (ctx, data) => {
    const [row] = await ctx.db
      .insert(products)
      .values({ orgId: ctx.principal.orgId, ...columnsFor(data) })
      .returning();
    return {
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  },
});

const updateProduct = defineCapability({
  name: "update_product",
  entity: "product",
  operation: "update",
  effect: "write",
  title: "Update product",
  description: "Changes a product. Send only the fields to change.",
  input: updateProductSchema.extend({ id: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  revalidate: (input) => ["/products", `/products/${input.id}`],
  facts: (ctx, input) => productFacts(ctx, input.id),
  handler: async (ctx, { id, ...data }) => {
    await checkRateFits(ctx, id, data);
    const [row] = await ctx.db
      .update(products)
      .set({ ...patchFor(data), updatedAt: ctx.now() })
      .where(and(eq(products.id, id), eq(products.orgId, ctx.principal.orgId)))
      .returning({ id: products.id });
    if (!row) throw new CapabilityError("not_found", "Product not found");
    return row;
  },
});

const deleteProduct = defineCapability({
  name: "delete_product",
  entity: "product",
  operation: "delete",
  effect: "write",
  title: "Delete product",
  description: "Deletes a product for good.",
  input: z.object({ id: z.uuid() }),
  output: z.object({ id: z.uuid() }),
  // A hard delete cannot be undone, so it stays on the web.
  risk: "R3",
  permission: "books.write",
  surfaces: ["web"],
  revalidate: () => ["/products"],
  handler: async (ctx, { id }) => {
    const [row] = await ctx.db
      .delete(products)
      .where(and(eq(products.id, id), eq(products.orgId, ctx.principal.orgId)))
      .returning({ id: products.id });
    if (!row) throw new CapabilityError("not_found", "Product not found");
    return row;
  },
});

export const productArea = {
  entities: [productEntity],
  capabilities: [
    searchProducts,
    getProduct,
    createProduct,
    updateProduct,
    deleteProduct,
  ],
};
