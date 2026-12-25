import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { products } from "@opentab/db/schema";
import { createProductSchema, updateProductSchema } from "@/lib/entities";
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
  unit: z.string(),
  taxCategory: z.string(),
  vatRate: nullableText,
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
    unitPrice: data.unitPrice.toFixed(2),
    unit: data.unit,
    taxCategory: data.taxCategory,
    vatRate: data.vatRate !== undefined ? data.vatRate.toFixed(2) : null,
    active: data.active,
  };
}

/** Only the columns the caller sent: drizzle leaves an undefined value out of `set`. */
function patchFor(data: ProductPatch) {
  return {
    name: data.name,
    description:
      data.description === undefined ? undefined : data.description || null,
    unitPrice: data.unitPrice?.toFixed(2),
    unit: data.unit,
    taxCategory: data.taxCategory,
    vatRate:
      data.vatRate === undefined
        ? undefined
        : (data.vatRate?.toFixed(2) ?? null),
    active: data.active,
  };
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
