"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { FormError } from "@/components/forms/use-refusal";
import type { CapabilityErrorDto, CapabilityResult } from "@/lib/capabilities";
import { saleErrorKey } from "@/lib/invoicing/client";

/** What a save of a document answers. An answer without an id is one `handled` takes. */
export type SavedDocument = CapabilityResult<{
  id?: string;
  status?: string;
  replayed?: boolean;
}>;

/** What stops a save: the error to show, or `true` when the form shows it itself. */
export type Stop = FormError | true | undefined;

/** What the form shows after a save that did not open the document: a refusal, the document that was saved with the first content, or a lost answer. */
export type DocumentOutcome =
  | { refused: CapabilityErrorDto | FormError }
  | { kept: string }
  | "lost"
  | null;

/**
 * Sends a form and opens the saved document. The same open form sends the same
 * attempt id, so a second send, also after a lost answer, never makes a second
 * document. `check` runs before the call and `handled` reads its answer.
 */
export function useDocumentSubmit<R extends SavedDocument = SavedDocument>(
  path: string,
  handled?: (result: R) => Stop,
) {
  const router = useRouter();
  const [outcome, setOutcome] = useState<DocumentOutcome>(null);
  const [pending, start] = useTransition();
  // The content of every send. A kept answer on a resend of the same content
  // opens the document: nothing the user sees can have changed since.
  const sent = useRef(new Set<string>());

  const refuse = (refused: CapabilityErrorDto | FormError) => {
    const { key } = "key" in refused ? refused : saleErrorKey(refused);
    // The card shows the new left to credit; what the user typed stays.
    if (key.startsWith("overCredit")) router.refresh();
    setOutcome({ refused });
  };

  const save = (
    content: unknown,
    send: () => Promise<R>,
    check?: () => Stop | Promise<Stop>,
  ) => {
    setOutcome(null);
    start(async () => {
      const key = JSON.stringify(content);
      const repeat = sent.current.has(key);
      sent.current.add(key);
      let stop: Stop;
      let r: R | undefined;
      try {
        stop = await check?.();
        if (!stop) {
          r = await send();
          stop = handled?.(r);
        }
      } catch {
        setOutcome("lost");
        return;
      }
      if (stop === true) return;
      if (stop) return refuse(stop);
      const answer: SavedDocument = r!;
      if (!answer.ok) return refuse(answer.error);
      const { id, status, replayed } = answer.data;
      if (!id) return refuse({ key: "generic" });
      const kept = replayed && status !== "draft";
      if (!kept || (repeat && sent.current.size === 1)) {
        router.push(`${path}/${id}`);
        return;
      }
      setOutcome({ kept: id });
    });
  };
  return { save, pending, outcome };
}
