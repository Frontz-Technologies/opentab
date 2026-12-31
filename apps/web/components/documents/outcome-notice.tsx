"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useRefusal } from "@/components/forms/use-refusal";
import type { saleErrorKey } from "@/lib/invoicing/client";
import type { DocumentOutcome } from "./use-document-submit";

/** The box of a notice; it takes the focus, because the save buttons are far below it. */
function Notice({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      role="alert"
      tabIndex={-1}
      className="bg-error/10 text-error rounded-lg p-3 text-sm outline-none"
      ref={ref}
    >
      {children}
    </div>
  );
}

/** What a save answered: a refusal, a notice that the first content was kept, or a lost answer. With `currencyCode`, the amount of a refusal is money in that currency. */
export function DocumentOutcomeNotice({
  outcome,
  path,
  texts,
  currencyCode,
  keyOf,
}: {
  outcome: Exclude<DocumentOutcome, null>;
  /** Where a named document opens: `<path>/<id>`. */
  path: string;
  /** The words that depend on the kind of document. */
  texts: { lost: string; kept: string; open: string; refusedLink: string };
  currencyCode?: string;
  /** The words of a refused capability: an expense passes `purchaseErrorKey`. */
  keyOf?: typeof saleErrorKey;
}) {
  const refusalOf = useRefusal(keyOf);

  if (outcome === "lost") return <Notice>{texts.lost}</Notice>;

  if ("kept" in outcome) {
    return (
      <Notice>
        {texts.kept}
        <Link href={`${path}/${outcome.kept}`} className="ml-1 underline">
          {texts.open}
        </Link>
      </Notice>
    );
  }

  const { text, documentId } = refusalOf(outcome.refused, currencyCode);
  return (
    <Notice>
      {text}
      {documentId && (
        <Link href={`${path}/${documentId}`} className="ml-1 underline">
          {texts.refusedLink}
        </Link>
      )}
    </Notice>
  );
}
