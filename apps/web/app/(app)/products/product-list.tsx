"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Package, Plus, SearchX } from "lucide-react";
import type { Product } from "@opentab/db/schema";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatDecimal, formatUnitPrice } from "@/lib/currency";
import type { UnitCode } from "@/lib/books/client";
import type { LINE_CATEGORIES } from "@/lib/books/client";

type LineCategory = (typeof LINE_CATEGORIES)[number];

interface ProductListProps {
  products: Product[];
}

export function ProductList({ products }: ProductListProps) {
  const t = useTranslations("products");
  const numberFormat = useNumberFormat();
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);

  const filtered = products.filter((p) => {
    const matchesSearch =
      !search || p.name.toLowerCase().includes(search.toLowerCase());
    const matchesActive = showInactive || p.active;
    return matchesSearch && matchesActive;
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Input
          placeholder={t("searchPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-sm"
        />
        <label
          htmlFor="showInactive"
          className="flex items-center gap-2 text-sm text-on-surface/60 cursor-pointer"
        >
          <Checkbox
            id="showInactive"
            checked={showInactive}
            onCheckedChange={(v) => setShowInactive(v === true)}
          />
          {t("showInactive")}
        </label>
      </div>

      {filtered.length === 0 ? (
        products.length === 0 ? (
          <div className="flex flex-col items-center text-center py-16 px-6">
            <Package className="h-12 w-12 text-on-surface-variant mb-4" />
            <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
              {t("noProducts")}
            </h3>
            <p className="text-sm text-on-surface-variant max-w-sm mb-6">
              {t("noProductsDescription")}
            </p>
            <Link
              href="/products/new"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
            >
              <Plus className="h-[18px] w-[18px]" />
              {t("addProduct")}
            </Link>
          </div>
        ) : (
          <div className="text-center py-12 text-on-surface-variant">
            <SearchX className="h-9 w-9 mx-auto mb-2" />
            <p className="text-sm">{t("noResultsMatch")}</p>
          </div>
        )
      ) : (
        <div className="bg-surface-container rounded-xl overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="border-b border-on-surface/10">
                <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                  {t("name")}
                </th>
                <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                  {t("unitPrice")}
                </th>
                <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                  {t("unit")}
                </th>
                <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                  {t("taxCategory")}
                </th>
                <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((product) => (
                <tr
                  key={product.id}
                  className="border-b border-on-surface/5 hover:bg-surface-container-low transition-colors"
                >
                  <td className="px-4 py-3">
                    <Link
                      href={`/products/${product.id}`}
                      className="text-on-surface hover:text-primary transition-colors font-medium"
                    >
                      {product.name}
                    </Link>
                    {product.description && (
                      <p className="text-xs text-on-surface/40 mt-0.5">
                        {product.description}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-on-surface font-label text-sm">
                    {formatUnitPrice(Number(product.unitPrice), numberFormat)}
                  </td>
                  <td className="px-4 py-3 text-on-surface/60 text-sm">
                    {t(`unitCodes.${product.unitCode as UnitCode}`)}
                  </td>
                  <td className="px-4 py-3 text-on-surface/60 text-sm">
                    {t(`categories.${product.categoryCode as LineCategory}`)}
                    {product.categoryCode === "S" &&
                      product.rate &&
                      ` ${formatDecimal(Number(product.rate), numberFormat)}%`}
                  </td>
                  <td className="px-4 py-3">
                    <Badge
                      className={
                        product.active
                          ? "bg-primary text-on-primary"
                          : "bg-surface-container-highest text-on-surface/40"
                      }
                      variant="outline"
                    >
                      {product.active ? t("active") : t("inactive")}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
