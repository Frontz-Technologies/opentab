"use client";

import { useEffect } from "react";

// Sets data-hydrated on <html> once hydrated; E2E tests wait for it so clicks
// are not lost to an inert page.
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return null;
}
