"use client";

import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, Package, Plus, X } from "lucide-react";
import type { Product } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { MoneyDisplay } from "@/components/ui/money-display";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { randomUUID } from "@/lib/random-uuid";
import { cn } from "@/lib/utils";
import type { LineField } from "@/lib/entities/document-line";

export interface LineItem {
  id: string;
  productId: string;
  sortOrder: number;
  name: string;
  description: string;
  quantity: string;
  unitPrice: string;
  unit: string;
  taxCategory: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

interface LineItemsBuilderProps {
  items: LineItem[];
  onChange: (items: LineItem[]) => void;
  products?: Product[];
  defaultTaxRate: string;
  usesInclusiveTax: boolean;
  /** ISO currency code for formatting taxAmount / lineTotal cells. */
  currencyCode?: string;
  /** Line-item IDs currently in receipt-extraction preview state. */
  previewIds?: Set<string>;
  /** Fires the first time a previewed row's cell is edited. */
  onItemEdit?: (id: string) => void;
  /** When false, the per-row Description <Input> is hidden. The
   *  description column itself stays in the DB; this only affects render. */
  showDescription?: boolean;
  /** The wrong fields of each row, by row index. The builder words them. */
  fieldErrors?: Array<LineField[] | undefined>;
  /** The sum of the rows is too large to save, though each row fits. */
  totalInvalid?: boolean;
  /** Moves the focus to the first wrong field each time the number changes. */
  focusSignal?: number;
  /** When false, rows keep their saved amounts until the toggle flips or a
   *  row is edited. Saved amounts may not recompute exactly. */
  recalcOnMount?: boolean;
  /** Texts for a row whose rate is empty, and one click to fill it in. Unset: no hint. */
  emptyRateHint?: {
    message: (itemId: string) => string;
    useLabel: string;
    noVatLabel: string;
  };
  /** Footer amounts to show instead of the ones computed from the rows, for a
   *  caller whose saved total follows another rule (kept saved lines). */
  footerTotals?: { subtotal: number; tax: number; total: number };
}

function FieldError({ message, id }: { message?: string; id?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-error">
      {message}
    </p>
  );
}

/** After a refused save (the signal goes up) the focus goes to the first wrong field in `root`. */
export function useFocusFirstInvalid(
  root: RefObject<HTMLElement | null>,
  signal: number,
) {
  useEffect(() => {
    if (signal > 0)
      root.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid]')
        ?.focus();
  }, [root, signal]);
}

/** Marks an input whose field is wrong and points it at the error text. */
function errorProps(wrong: boolean, id: string) {
  return wrong ? { "aria-invalid": true, "aria-describedby": id } : undefined;
}

/** Under a row with an empty rate: says so, and fills a rate with one click. */
function EmptyRateHint({
  hint,
  message,
  onFill,
  defaultTaxRate,
}: {
  hint: { useLabel: string; noVatLabel: string };
  message: string;
  onFill: (rate: string) => void;
  defaultTaxRate: string;
}) {
  return (
    <div className="col-span-2 md:col-span-full flex flex-wrap items-center gap-2 text-xs text-on-surface-variant">
      <span>{message}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onFill(defaultTaxRate)}
      >
        {hint.useLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onFill("0")}
      >
        {hint.noVatLabel}
      </Button>
    </div>
  );
}

/** The column header row is hidden on a phone, so each cell names itself. */
const mobileLabel =
  "md:hidden block text-xs font-label text-on-surface/60 mb-1";

function createEmptyItem(sortOrder: number, defaultTaxRate: string): LineItem {
  return {
    id: randomUUID(),
    productId: "",
    sortOrder,
    name: "",
    description: "",
    quantity: "1",
    unitPrice: "0.00",
    unit: "",
    taxCategory: "standard",
    taxRate: defaultTaxRate,
    taxAmount: "0.00",
    lineTotal: "0.00",
  };
}

function recalcItem(item: LineItem, usesInclusiveTax: boolean): LineItem {
  const result = calculateLineTotal({
    quantity: item.quantity || "0",
    unitPrice: item.unitPrice || "0",
    taxRate: item.taxRate || "0",
    usesInclusiveTax,
  });
  return { ...item, taxAmount: result.taxAmount, lineTotal: result.lineTotal };
}

export function LineItemsBuilder({
  items,
  onChange,
  products,
  defaultTaxRate,
  usesInclusiveTax,
  currencyCode = "EUR",
  previewIds,
  onItemEdit,
  showDescription = true,
  fieldErrors,
  totalInvalid = false,
  focusSignal = 0,
  recalcOnMount = true,
  footerTotals,
  emptyRateHint,
}: LineItemsBuilderProps) {
  const t = useTranslations("invoices");
  const tLine = useTranslations("lineItems");
  const root = useRef<HTMLDivElement>(null);

  useFocusFirstInvalid(root, focusSignal);

  // The rate fields by row id: a click on a hint button removes the button, so
  // the focus goes to the rate it filled.
  const rateCells = useRef(new Map<string, HTMLElement>());

  const updateItem = useCallback(
    (index: number, field: keyof LineItem, value: string) => {
      const updated = [...items];
      const target = updated[index];
      if (target && previewIds?.has(target.id)) {
        onItemEdit?.(target.id);
      }
      updated[index] = { ...target, [field]: value };
      updated[index] = recalcItem(updated[index], usesInclusiveTax);
      onChange(updated);
    },
    [items, onChange, usesInclusiveTax, previewIds, onItemEdit],
  );

  const fillRate = (index: number, rate: string) => {
    updateItem(index, "taxRate", rate);
    const id = items[index]?.id;
    rateCells.current
      .get(id ?? "")
      ?.querySelector("input")
      ?.focus();
  };

  const addItem = useCallback(() => {
    const newItem = createEmptyItem(items.length, defaultTaxRate);
    onChange([...items, newItem]);
  }, [items, onChange, defaultTaxRate]);

  const addFromProduct = useCallback(
    (product: Product) => {
      const newItem: LineItem = {
        id: randomUUID(),
        productId: product.id,
        sortOrder: items.length,
        name: product.name,
        description: product.description ?? "",
        quantity: "1",
        unitPrice: product.unitPrice,
        unit: product.unit,
        taxCategory: product.taxCategory,
        taxRate: product.vatRate ?? defaultTaxRate,
        taxAmount: "0.00",
        lineTotal: "0.00",
      };
      const recalced = recalcItem(newItem, usesInclusiveTax);
      onChange([...items, recalced]);
    },
    [items, onChange, defaultTaxRate, usesInclusiveTax],
  );

  const removeItem = useCallback(
    (index: number) => {
      const updated = items.filter((_, i) => i !== index);
      updated.forEach((item, i) => (item.sortOrder = i));
      onChange(updated);
    },
    [items, onChange],
  );

  const moveItem = useCallback(
    (from: number, to: number) => {
      if (to < 0 || to >= items.length) return;
      const updated = [...items];
      const [moved] = updated.splice(from, 1);
      updated.splice(to, 0, moved);
      updated.forEach((item, i) => (item.sortOrder = i));
      onChange(updated);
    },
    [items, onChange],
  );

  const [showProductPicker, setShowProductPicker] = useState(false);

  // An inclusive-tax flip must recompute every row; rows added before the flip
  // keep stale taxAmount/lineTotal otherwise.
  const lastToggle = useRef(usesInclusiveTax);
  useEffect(() => {
    const flipped = lastToggle.current !== usesInclusiveTax;
    lastToggle.current = usesInclusiveTax;
    if (!flipped && !recalcOnMount) return;
    let dirty = false;
    const updated = items.map((item) => {
      const recalced = recalcItem(item, usesInclusiveTax);
      if (
        recalced.taxAmount !== item.taxAmount ||
        recalced.lineTotal !== item.lineTotal
      ) {
        dirty = true;
        return recalced;
      }
      return item;
    });
    if (dirty) onChange(updated);
    // We intentionally only depend on the toggle. Including `items` would
    // make every normal edit re-trigger this effect (and recalcItem already
    // runs inside updateItem/addFromProduct for the row being edited).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usesInclusiveTax]);

  // Uses the server's totals function so the footer matches what is saved,
  // unless the caller passes its own footer totals.
  const totals = calculateInvoiceTotals(
    items.map((item) => ({
      quantity: item.quantity || "0",
      unitPrice: item.unitPrice || "0",
      taxRate: item.taxRate || "0",
    })),
    usesInclusiveTax,
  );
  const subtotal = footerTotals?.subtotal ?? Number(totals.subtotal);
  const totalTax = footerTotals?.tax ?? Number(totals.taxAmount);
  const total = footerTotals?.total ?? Number(totals.total);

  return (
    <div className="space-y-4" ref={root}>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {products && products.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShowProductPicker(!showProductPicker)}
          >
            <Package className="h-4 w-4 mr-1" />
            {t("addFromCatalogue")}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={addItem}>
          <Plus className="h-4 w-4 mr-1" />
          {t("addItem")}
        </Button>
      </div>

      {showProductPicker && products && (
        <div className="bg-surface-container-low rounded-lg p-3 space-y-1">
          {products
            .filter((p) => p.active)
            .map((product) => (
              <button
                key={product.id}
                type="button"
                className="w-full text-left px-3 py-2 rounded hover:bg-surface-container transition-colors text-sm"
                onClick={() => {
                  addFromProduct(product);
                  setShowProductPicker(false);
                }}
              >
                <span className="font-medium text-on-surface">
                  {product.name}
                </span>
                <span className="text-on-surface/50 ml-2">
                  {product.unitPrice} / {product.unit}
                </span>
              </button>
            ))}
        </div>
      )}

      {items.length === 0 ? (
        <div className="text-center py-8 text-on-surface/50 text-sm">
          {t("noLineItems", { action: t("addItem") })}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="hidden md:grid grid-cols-[1fr_80px_100px_80px_100px_100px_40px] gap-2 px-2 text-xs font-label text-on-surface/60">
            <span>{t("itemName")}</span>
            <span>{t("quantity")}</span>
            <span>{t("unitPrice")}</span>
            <span>{t("taxRate")}</span>
            <span>{t("taxAmount")}</span>
            <span className="text-right">{t("lineTotal")}</span>
            <span />
          </div>

          {items.map((item, index) => {
            const wrong = (f: LineField) =>
              fieldErrors?.[index]?.includes(f) ?? false;
            const errId = (f: LineField) => `${item.id}-${f}-error`;
            // A field with its own message points at it, else at the line's.
            const mark = (f: LineField) =>
              wrong(f)
                ? errorProps(true, errId(f))
                : errorProps(wrong("amount"), errId("amount"));
            return (
              <div
                key={item.id}
                className={cn(
                  "grid grid-cols-2 md:grid-cols-[1fr_80px_100px_80px_100px_100px_40px] gap-2 md:items-start bg-surface-container rounded-lg p-2",
                  previewIds?.has(item.id) &&
                    "bg-primary/10 outline outline-1 outline-primary/15 outline-offset-0 transition-colors duration-200",
                )}
              >
                <div className="col-span-2 md:col-span-1 min-w-0 space-y-1">
                  <Input
                    value={item.name}
                    onChange={(e) => updateItem(index, "name", e.target.value)}
                    placeholder={t("itemName")}
                    className="h-8 text-sm"
                    {...errorProps(wrong("name"), errId("name"))}
                  />
                  <FieldError
                    message={wrong("name") ? tLine("name") : undefined}
                    id={errId("name")}
                  />
                  {showDescription && (
                    <Input
                      value={item.description}
                      onChange={(e) =>
                        updateItem(index, "description", e.target.value)
                      }
                      placeholder={t("itemDescription")}
                      className="h-7 text-xs text-on-surface/60"
                    />
                  )}
                </div>
                <div className="min-w-0">
                  <span className={mobileLabel}>{t("quantity")}</span>
                  <MoneyInput
                    value={item.quantity}
                    onChange={(v) => updateItem(index, "quantity", v)}
                    decimalScale={4}
                    aria-label={t("quantity")}
                    {...mark("quantity")}
                  />
                  <FieldError
                    message={wrong("quantity") ? tLine("quantity") : undefined}
                    id={errId("quantity")}
                  />
                </div>
                <div className="min-w-0">
                  <span className={mobileLabel}>{t("unitPrice")}</span>
                  <MoneyInput
                    value={item.unitPrice}
                    onChange={(v) => updateItem(index, "unitPrice", v)}
                    decimalScale={2}
                    aria-label={t("unitPrice")}
                    {...mark("unitPrice")}
                  />
                  <FieldError
                    message={
                      wrong("unitPrice") ? tLine("unitPrice") : undefined
                    }
                    id={errId("unitPrice")}
                  />
                </div>
                <div
                  className="min-w-0"
                  ref={(el) => {
                    if (el) rateCells.current.set(item.id, el);
                    else rateCells.current.delete(item.id);
                  }}
                >
                  <span className={mobileLabel}>{t("taxRate")}</span>
                  <MoneyInput
                    value={item.taxRate}
                    onChange={(v) => updateItem(index, "taxRate", v)}
                    decimalScale={2}
                    aria-label={t("taxRate")}
                    {...mark("taxRate")}
                  />
                  <FieldError
                    message={wrong("taxRate") ? tLine("taxRate") : undefined}
                    id={errId("taxRate")}
                  />
                </div>
                <div className="min-w-0 md:flex md:h-8 md:items-center md:justify-end">
                  <span className={mobileLabel}>{t("taxAmount")}</span>
                  <MoneyDisplay
                    amount={item.taxAmount}
                    currencyCode={currencyCode}
                    align="right"
                    className="text-sm text-on-surface/60 font-mono px-2"
                  />
                </div>
                <div className="min-w-0 md:flex md:h-8 md:items-center md:justify-end">
                  <span className={mobileLabel}>{t("lineTotal")}</span>
                  <MoneyDisplay
                    amount={item.lineTotal}
                    currencyCode={currencyCode}
                    align="right"
                    className="text-sm text-on-surface font-mono font-medium px-2"
                  />
                </div>
                <div className="flex items-center justify-end gap-4 md:flex-col md:items-stretch md:justify-start md:gap-0.5">
                  <button
                    type="button"
                    onClick={() => moveItem(index, index - 1)}
                    aria-label={tLine("moveUp", { number: index + 1 })}
                    className="text-on-surface/40 hover:text-on-surface text-xs leading-none p-1.5 md:p-0"
                    disabled={index === 0}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(index)}
                    aria-label={tLine("remove", { number: index + 1 })}
                    className="text-tertiary/60 hover:text-tertiary text-xs leading-none p-1.5 md:p-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveItem(index, index + 1)}
                    aria-label={tLine("moveDown", { number: index + 1 })}
                    className="text-on-surface/40 hover:text-on-surface text-xs leading-none p-1.5 md:p-0"
                    disabled={index === items.length - 1}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
                {wrong("amount") && (
                  <div className="col-span-2 md:col-span-full">
                    <FieldError
                      message={tLine("amount")}
                      id={errId("amount")}
                    />
                  </div>
                )}
                {emptyRateHint && item.taxRate.trim() === "" && (
                  <EmptyRateHint
                    hint={emptyRateHint}
                    message={emptyRateHint.message(item.id)}
                    onFill={(rate) => fillRate(index, rate)}
                    defaultTaxRate={defaultTaxRate}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {items.length > 0 && (
        <div className="flex justify-end">
          <div className="w-full sm:w-64 space-y-1 text-sm">
            <div className="flex justify-between text-on-surface/60">
              <span>{t("subtotal")}</span>
              <MoneyDisplay
                amount={subtotal}
                currencyCode={currencyCode}
                align="right"
                className="font-mono"
              />
            </div>
            <div className="flex justify-between text-on-surface/60">
              <span>{t("taxAmount")}</span>
              <MoneyDisplay
                amount={totalTax}
                currencyCode={currencyCode}
                align="right"
                className="font-mono"
              />
            </div>
            <div className="flex justify-between text-on-surface font-semibold border-t border-on-surface/10 pt-1">
              <span>{t("totalAmount")}</span>
              <MoneyDisplay
                amount={total}
                currencyCode={currencyCode}
                align="right"
                className="font-mono"
              />
            </div>
            {totalInvalid && (
              <p
                id="line-items-total-error"
                role="alert"
                tabIndex={-1}
                data-invalid
                className="mt-1 text-xs text-error"
              >
                {tLine("total")}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
