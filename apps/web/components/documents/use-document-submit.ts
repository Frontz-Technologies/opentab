"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { KeyRefusal } from "@/components/forms/use-refusal";
import type { CapabilityResult } from "@/lib/capabilities";
import { saleErrorKey } from "@/lib/invoicing/client";

/** What a save of a document answers: a capability's result, or a refusal already named by its key (the form's own check, and the bill actions, which also answer `id`). */
export type DocumentSaveResult =
  | CapabilityResult<{ id: string; status?: string; replayed?: boolean }>
  | { ok: true; id: string; firstContentKept?: true }
  | KeyRefusal;

/** What the form shows after a save that did not open the document: a refusal, a notice that it was saved with the first content, or a lost answer. */
export type DocumentOutcome = DocumentSaveResult | "lost" | null;

/** The saved document, and whether it was saved with the first content. */
export function savedOf(r: Extract<DocumentSaveResult, { ok: true }>) {
  return "data" in r
    ? { id: r.data.id, kept: !!r.data.replayed && r.data.status !== "draft" }
    : { id: r.id, kept: !!r.firstContentKept };
}

/**
 * Sends a form and opens the saved document. The same open form sends the same
 * attempt id, so a second send, also after a lost answer, never makes a second
 * document. `handled`: an answer the form shows itself.
 */
export function useDocumentSubmit<
  R extends DocumentSaveResult = DocumentSaveResult,
>(path: string, handled?: (result: R) => boolean) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<DocumentOutcome>(null);
  const [pending, start] = useTransition();
  // The content of every send. A kept answer on a resend of the same content
  // opens the document: nothing the user sees can have changed since.
  const sent = useRef(new Set<string>());
  const save = (content: unknown, send: () => Promise<R>) => {
    setOutcome(null);
    start(async () => {
      const key = JSON.stringify(content);
      const repeat = sent.current.has(key);
      sent.current.add(key);
      let r: R;
      try {
        r = await send();
      } catch {
        setOutcome("lost");
        return;
      }
      // The card shows the new left to credit; what the user typed stays.
      if (!r.ok) {
        const refusal = "error" in r ? saleErrorKey(r.error) : r;
        if (refusal.key.startsWith("overCredit")) router.refresh();
      }
      if (handled?.(r)) return;
      if (r.ok) {
        const { id, kept } = savedOf(r);
        if (!kept || (repeat && sent.current.size === 1)) {
          router.push(`${path}/${id}`);
          return;
        }
      }
      setOutcome(r);
    });
  };
  return { save, pending, outcome };
}
