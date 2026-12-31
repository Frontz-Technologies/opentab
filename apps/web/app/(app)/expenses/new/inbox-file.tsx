"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";

/**
 * A PDF as a local copy: the server forbids framing its own pages. The type is
 * stated here, so other bytes are never shown as a page.
 */
function usePdfCopy(href: string | null, failed: () => void) {
  const [copy, setCopy] = useState<string | null>(null);
  useEffect(() => {
    if (!href) return;
    let url: string | null = null;
    let gone = false;
    fetch(href)
      .then(async (answer) => {
        if (gone) return;
        if (!answer.ok) return failed();
        const bytes = await answer.arrayBuffer();
        if (gone) return;
        url = URL.createObjectURL(
          new Blob([bytes], { type: "application/pdf" }),
        );
        setCopy(url);
      })
      // The link to the file stays.
      .catch(() => {
        if (!gone) failed();
      });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [href, failed]);
  return copy;
}

const TYPED_IN = "input, textarea, [contenteditable='true']";

/**
 * Chrome's PDF viewer takes the focus when the copy has loaded, seconds after
 * the form is in use, and what the person types then is lost: the field gets it
 * back. A frame the person goes to, by Tab or with the pointer, keeps it.
 */
function useKeepTyping(frame: RefObject<HTMLIFrameElement | null>) {
  useEffect(() => {
    let field: HTMLElement | null = null;
    let tabbed = false;
    const focused = (e: FocusEvent) => {
      const at = e.target as HTMLElement;
      if (at !== frame.current) field = at.matches(TYPED_IN) ? at : null;
    };
    const pressed = (e: KeyboardEvent) => {
      tabbed = e.key === "Tab";
    };
    const released = () => {
      tabbed = false;
    };
    const left = () => {
      const taken = frame.current;
      if (!taken || document.activeElement !== taken) return;
      if (tabbed || taken.matches(":hover")) return;
      const back = field;
      // Not inside the blur itself: the browser ignores a focus() there.
      setTimeout(() => back?.focus({ preventScroll: true }));
    };
    document.addEventListener("focusin", focused);
    document.addEventListener("keydown", pressed, true);
    document.addEventListener("keyup", released, true);
    window.addEventListener("blur", left);
    return () => {
      document.removeEventListener("focusin", focused);
      document.removeEventListener("keydown", pressed, true);
      document.removeEventListener("keyup", released, true);
      window.removeEventListener("blur", left);
    };
  }, [frame]);
}

/** The file of the inbox item, beside the form that types its bill. */
export function InboxFile({
  name,
  mimeType,
  href,
}: {
  name: string;
  mimeType: string;
  /** Null: the stored file is gone. */
  href: string | null;
}) {
  const t = useTranslations("expenses.inbox");
  const [broken, setBroken] = useState(false);
  const fail = useCallback(() => setBroken(true), []);
  const shown = href && `${href}?preview=1`;
  const pdf = usePdfCopy(mimeType === "application/pdf" ? shown : null, fail);
  const frame = useRef<HTMLIFrameElement>(null);
  useKeepTyping(frame);
  return (
    <section
      data-testid="inbox-file"
      aria-label={t("file")}
      className={`${CARD} space-y-3 xl:sticky xl:top-6`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Paperclip aria-hidden className="h-[18px] w-[18px] shrink-0" />
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
          {name}
        </span>
      </div>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-block text-sm underline"
        >
          {t("openFile")}
        </a>
      )}
      {broken && (
        <p role="status" className="text-sm text-on-surface/60">
          {t("noPreview")}
        </p>
      )}
      {shown && !broken && mimeType.startsWith("image/") && (
        <img
          src={shown}
          onError={fail}
          alt={name}
          className="max-h-[70vh] w-full object-contain"
        />
      )}
      {pdf && (
        <iframe
          ref={frame}
          title={name}
          src={pdf}
          className="h-[60vh] w-full rounded-lg"
        />
      )}
    </section>
  );
}
