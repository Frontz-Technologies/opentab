import { Label } from "@/components/ui/label";

// Differs from shadcn `Input` (32px, 8px radius, focus ring); these forms use 48px inputs.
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
      {/* `block` replaces the Label's flex, `select-auto` re-enables text selection, `leading-5` sets the line height. */}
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
