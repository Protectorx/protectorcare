import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

/**
 * Calls `onTab` with the URL's `?tab=` value on mount and on EVERY navigation that carries one —
 * including a link to the page that is already open (e.g. the help assistant's "Take me there" to
 * /client-management?tab=pricing while Client Management is showing another tab), which doesn't
 * remount the page, so a tab seeded once from the URL would ignore it.
 */
export function useUrlTab(onTab: (tab: string) => void) {
  const location = useLocation();
  const cb = useRef(onTab);
  cb.current = onTab;
  useEffect(() => {
    const t = new URLSearchParams(location.search).get("tab");
    if (t) cb.current(t);
  }, [location.key, location.search]);
}
