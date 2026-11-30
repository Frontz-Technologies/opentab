import { Label } from "@/components/ui/label";

// The shadcn `Input` renders 32px tall with an 8px radius and a focus ring, so
// these forms keep their own 48px input look until the shadcn input is
// restyled to match. Move this string into `Input` then.
export const inputClass =
  "w-full bg-surface-container-lowest border-none rounded-xl px-4 h-12 text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:bg-surface-container-high transition-colors";

interface FieldProps {
  label: string;
  children: React.ReactNode;
  hint?: string;
  required?: boolean;
}

export function Field({ label, children, hint, required }: FieldProps) {
  return (
    <div className="space-y-1.5">
      {/* The overrides keep the block label these forms always had. */}
      <Label className="block leading-5 select-auto text-on-surface">
        {label}
        {required && <span className="text-tertiary ml-0.5">*</span>}
      </Label>
      {children}
      {hint && <p className="text-xs text-on-surface-variant/70">{hint}</p>}
    </div>
  );
}

export function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-headline text-lg font-bold text-on-surface mb-4">
      {children}
    </h3>
  );
}
