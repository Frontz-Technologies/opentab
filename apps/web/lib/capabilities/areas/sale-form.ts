import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { contacts, organisations, products } from "@opentab/db/schema";
import { newLineVatRate } from "@/lib/country";
import { todayFor } from "../core/context";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { reasonError } from "../core/errors";
import { lookUpRate } from "./documents/rate";

export const exchangeRateEntity = defineEntity({
  name: "exchange_rate",
  title: "exchange rate",
  description: "The rate of a day against the company's own currency.",
  singleton: true,
});

export const saleFormEntity = defineEntity({
  name: "sale_form",
  title: "sale form",
  description: "What the invoice and quote forms are filled from.",
  singleton: true,
});

/** One read for the new invoice and the new quote form; the names are the form's props. */
export const getSaleFormOptions = defineCapability({
  name: "get_sale_form_options",
  entity: "sale_form",
  operation: "get",
  effect: "read",
  risk: "R0",
  permission: "books.write",
  surfaces: ["web"],
  title: "Get the options of a sale form",
  description:
    "Returns the clients, active products, currency, VAT rate and day a new invoice or quote starts with.",
  input: z.strictObject({}),
  output: z.object({
    contacts: z.array(
      z.object({
        id: z.uuid(),
        displayName: z.string(),
        defaultCurrency: z.string().nullable(),
        defaultPaymentTerms: z.number().nullable(),
      }),
    ),
    products: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        description: z.string().nullable(),
        unitPrice: z.string(),
        unitCode: z.string(),
        categoryCode: z.string(),
        rate: z.string().nullable(),
      }),
    ),
    baseCurrency: z.string(),
    defaultTaxRate: z.string(),
    today: z.string(),
  }),
  handler: async (ctx) => {
    const { orgId } = ctx.principal;
    const [org] = await ctx.db
      .select({
        countryCode: organisations.countryCode,
        vatRegistered: organisations.vatRegistered,
      })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const clients = await ctx.db
      .select({
        id: contacts.id,
        displayName: contacts.displayName,
        defaultCurrency: contacts.defaultCurrency,
        defaultPaymentTerms: contacts.defaultPaymentTerms,
      })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          inArray(contacts.type, ["client", "both"]),
        ),
      )
      .orderBy(desc(contacts.createdAt));
    const active = await ctx.db
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
        unitPrice: products.unitPrice,
        unitCode: products.unitCode,
        categoryCode: products.categoryCode,
        rate: products.rate,
      })
      .from(products)
      .where(and(eq(products.orgId, orgId), eq(products.active, true)))
      .orderBy(products.name);
    return {
      contacts: clients,
      products: active,
      baseCurrency: ctx.org.baseCurrency,
      defaultTaxRate: newLineVatRate(org),
      today: todayFor(ctx),
    };
  },
});

/** What the sale, quote and payment forms look up while they are filled in. */
export const getSaleRate = defineCapability({
  name: "get_sale_rate",
  entity: "exchange_rate",
  operation: "get",
  effect: "read",
  risk: "R0",
  permission: "books.write",
  surfaces: ["web"],
  title: "Get the exchange rate of a sale",
  description:
    "Returns the day's rate of a foreign currency against the company's own, or says that none is known.",
  input: z.strictObject({ currency: z.string().length(3), date: z.iso.date() }),
  output: z.object({ rate: z.string() }),
  // The rate may come from an outside source: looked up before the transaction.
  prepare: (input, orgId) => lookUpRate(orgId, input),
  handler: async (_ctx, _input, found) => {
    if (!found?.rate) {
      throw reasonError(
        "unavailable",
        "No exchange rate for this date",
        "exchange_rate_required",
      );
    }
    return { rate: found.rate };
  },
});
