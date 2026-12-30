"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateInvoiceNumberingSchema } from "@/lib/entities";
import { previewInvoiceNumbering, updateInvoiceNumbering } from "./actions";

interface InitialState {
  prefix: string;
  digitCount: number;
  includeYear: boolean;
  pattern: string | null;
  number: string;
  counter: number;
}

interface Answer {
  number: string;
  counter: number;
}

export function NumberingForm({ initial }: { initial: InitialState }) {
  const t = useTranslations("settingsNumbering");
  const tCommon = useTranslations("common");
  const [isPending, startTransition] = useTransition();

  const [prefix, setPrefix] = useState(initial.prefix);
  const [digitCount, setDigitCount] = useState(initial.digitCount);
  const [includeYear, setIncludeYear] = useState(initial.includeYear);
  const [pattern, setPattern] = useState(initial.pattern ?? "");
  // The first answer comes from the page; every later one from the query.
  const [answer, setAnswer] = useState<Answer | null>({
    number: initial.number,
    counter: initial.counter,
  });

  // A format the save would refuse shows no number.
  const valid = updateInvoiceNumberingSchema.safeParse({
    prefix,
    digitCount,
    includeYear,
    pattern,
  }).success;
  const shown = valid ? answer : null;

  // The number is the server's: asked 300 ms after the last change. The last
  // answer stays while waiting; a late answer for an older format is dropped.
  const requestSeq = useRef(0);
  const askedOnce = useRef(false);
  useEffect(() => {
    if (!askedOnce.current) {
      askedOnce.current = true;
      return;
    }
    const id = ++requestSeq.current;
    if (!valid) return;
    const timer = setTimeout(async () => {
      const formData = new FormData();
      formData.set("prefix", prefix);
      formData.set("digitCount", String(digitCount));
      formData.set("includeYear", includeYear ? "true" : "false");
      formData.set("pattern", pattern);
      const result = await previewInvoiceNumbering(formData);
      if (id !== requestSeq.current) return;
      setAnswer(
        result.ok
          ? { number: result.data.number, counter: result.data.counter }
          : null,
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [prefix, digitCount, includeYear, pattern, valid]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const formData = new FormData();
    formData.set("prefix", prefix);
    formData.set("digitCount", String(digitCount));
    formData.set("includeYear", includeYear ? "true" : "false");
    formData.set("pattern", pattern);
    startTransition(async () => {
      const result = await updateInvoiceNumbering(formData);
      if (result.ok) {
        toast.success(t("saved"));
      } else if (result.error.code === "forbidden") {
        toast.error(tCommon("noPermission"));
      } else {
        toast.error(t("validationFailed"));
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      <section className="bg-surface-container-low rounded-2xl p-6 space-y-4">
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("simpleSection")}
        </h2>

        <div>
          <label className="block text-sm font-label text-on-surface mb-1">
            {t("prefix")}
          </label>
          <Input
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            maxLength={20}
            disabled={pattern.length > 0}
          />
          <p className="text-xs text-on-surface-variant mt-1">
            {t("prefixHelp")}
          </p>
        </div>

        <div>
          <label className="block text-sm font-label text-on-surface mb-1">
            {t("digitCount")}
          </label>
          <Select
            value={String(digitCount)}
            onValueChange={(v) => {
              if (v) setDigitCount(Number(v));
            }}
            disabled={pattern.length > 0}
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[3, 4, 5, 6].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-on-surface-variant mt-1">
            {t("digitCountHelp")}
          </p>
        </div>

        <label
          htmlFor="includeYear"
          className="flex items-center gap-2 text-sm text-on-surface"
        >
          <Checkbox
            id="includeYear"
            checked={includeYear}
            onCheckedChange={(v) => setIncludeYear(v === true)}
            disabled={pattern.length > 0}
          />
          {t("includeYear")}
        </label>

        {shown && (
          <p className="text-sm text-on-surface-variant">
            {t("nextNumber")}:{" "}
            <span className="font-mono">{shown.counter}</span>
          </p>
        )}
      </section>

      <section className="bg-surface-container-low rounded-2xl p-6 space-y-4">
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("advancedSection")}
        </h2>

        <div>
          <label className="block text-sm font-label text-on-surface mb-1">
            {t("pattern")}
          </label>
          <Input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder={t("patternPlaceholder")}
            maxLength={60}
          />
          <p className="text-xs text-on-surface-variant mt-1">
            {t("patternHelp")}
          </p>
        </div>

        {pattern.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setPattern("")}
          >
            {t("useSimpleMode")}
          </Button>
        )}
      </section>

      <section className="bg-surface-container-low rounded-2xl p-6">
        <p className="text-sm text-on-surface-variant mb-2">{t("preview")}</p>
        <p
          data-testid="numbering-preview"
          className="font-mono text-xl font-bold text-primary"
        >
          {shown?.number ?? ""}
        </p>
      </section>

      <Button type="submit" disabled={isPending}>
        {t("save")}
      </Button>
    </form>
  );
}
