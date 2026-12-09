"use client";

import { useEffect } from "react";

// Sets data-hydrated on <html> once React has hydrated the page. End-to-end
// tests wait for it, so a fill or click is not lost to a page that is still
// inert. Renders nothing.
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = "true";
  }, []);
  return null;
}
