import { useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/**
 * Scrolls the app back to the top when the PATH changes.
 *
 * The real scroll container is the window: AppLayout's content column is `min-h-screen` (it grows
 * with its content) rather than a fixed-height overflow box, so the document scrolls, not <main>.
 * Any element opted in with `data-scroll-reset` (AppLayout marks its <main>) is reset too, in case a
 * layout constrains it. Search-param and hash-only changes are ignored (tab switches, filters,
 * anchors), and back/forward (POP) is left to the browser's own scroll restoration.
 *
 * Mount ONCE inside the router (App.tsx).
 */
export function resetScroll(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  // "instant" is the standard value; older TS DOM libs only know auto|smooth.
  window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
  const scroller = document.scrollingElement ?? document.documentElement;
  if (scroller) scroller.scrollTop = 0;
  document.querySelectorAll<HTMLElement>("[data-scroll-reset]").forEach((el) => {
    el.scrollTop = 0;
  });
}

export function ScrollToTop() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  // Read the latest hash/nav type inside the effect without making them dependencies: only a
  // PATHNAME change should trigger the reset.
  const hashRef = useRef(hash);
  hashRef.current = hash;
  const navTypeRef = useRef(navigationType);
  navTypeRef.current = navigationType;

  useEffect(() => {
    if (navTypeRef.current === "POP") return;
    if (hashRef.current) return;
    resetScroll();
  }, [pathname]);

  return null;
}
