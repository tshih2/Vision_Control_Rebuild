"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Renders children into document.body instead of wherever this component
 * sits in the tree. Fullscreen overlays (modals, lightboxes) use `position:
 * fixed`, which normally covers the viewport — but if ANY ancestor has a
 * transform, filter, backdrop-filter, perspective, or `contain`, that
 * ancestor becomes the containing block instead and the overlay gets stuck
 * inside its (small) box. A portal sidesteps the whole problem by mounting
 * straight onto <body>, with no ancestor in between at all.
 */
export default function Portal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(children, document.body);
}
