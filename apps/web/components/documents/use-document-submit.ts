"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/** What a save action of a document answers: the document, or the key of the text to show. */
export type DocumentSaveResult =
  | { ok: true; id: string; firstContentKept?: true }
  | {
      ok: false;
      key: string;
      amount?: string;
      /** The closed period of a refusal, as the user writes dates. */
      start?: string;
      end?: string;
      line?: number;
      field?: string;
      documentId?: string;
      code?: string;
    };

/** What the form shows after a save that did not open the document: a refusal, a notice that it was saved with the first content, or a lost answer. */
export type DocumentOutcome = DocumentSaveResult | "lost" | null;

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
      if (!r.ok && r.key.startsWith("overCredit")) router.refresh();
      if (handled?.(r)) return;
      if (
        r.ok &&
        (!r.firstContentKept || (repeat && sent.current.size === 1))
      ) {
        router.push(`${path}/${r.id}`);
        return;
      }
      setOutcome(r);
    });
  };
  return { save, pending, outcome };
}
