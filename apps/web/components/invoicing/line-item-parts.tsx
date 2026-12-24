import { Button } from "@/components/ui/button";

export function FieldError({ message, id }: { message?: string; id?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-error">
      {message}
    </p>
  );
}

/** Marks an input whose field is wrong and points it at the error text. */
export function errorProps(wrong: boolean, id: string) {
  return wrong ? { "aria-invalid": true, "aria-describedby": id } : undefined;
}

/** Under a row with an empty rate: says so, and fills a rate with one click. */
export function EmptyRateHint({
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
