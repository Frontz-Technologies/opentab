"use client";

import { useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ShieldAlert, X } from "lucide-react";

const DISMISS_KEY = "opentab:insecure-connection-banner-dismissed";

// Neither isSecureContext nor the dismiss flag changes while the page is
// open, so there is nothing to subscribe to.
const subscribe = () => () => {};

function shouldWarn(): boolean {
  if (window.isSecureContext) return false;
  try {
    return sessionStorage.getItem(DISMISS_KEY) !== "1";
  } catch {
    // sessionStorage blocked: show the banner every time.
    return true;
  }
}

// Shown on every page, login included, when the browser reports an insecure
// context: plain HTTP on a host other than localhost. OpenTab still works
// there, so this warns instead of blocking. Dismissal lasts for the browser
// tab's session only, so the warning comes back on the next visit.
export function InsecureConnectionBanner() {
  const t = useTranslations("insecureConnection");
  // Server snapshot is false: the server cannot know the browser's context.
  const insecure = useSyncExternalStore(subscribe, shouldWarn, () => false);
  const [dismissed, setDismissed] = useState(false);

  if (!insecure || dismissed) return null;

  function dismiss() {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // sessionStorage blocked: hide for this page view only.
    }
    setDismissed(true);
  }

  return (
    <div
      role="alert"
      data-testid="insecure-connection-banner"
      className="sticky top-0 z-50 flex items-center justify-center gap-3 bg-warning-container px-4 py-2 text-xs text-on-warning-container"
    >
      <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
      <span>{t("bannerText")}</span>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("dismiss")}
        className="shrink-0 rounded p-1 hover:bg-warning/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
