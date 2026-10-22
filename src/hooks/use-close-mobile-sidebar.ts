import { useCallback, useEffect, useRef, type MouseEvent } from "react";
import { useLocation } from "react-router-dom";
import { useSidebar } from "@/components/ui/sidebar";

/**
 * Phones: the sidebar is a drawer (a sheet over the page). Once the user has picked where to go it
 * must get out of the way — before this it stayed open over the new page until tapped outside.
 *
 * - Any route change (a sidebar link, the workspace switch, a programmatic navigate) closes it.
 * - A plain tap on a link inside the drawer closes it too, so tapping the page you are already on
 *   (no route change) also dismisses it.
 *
 * Desktop is untouched: the expanded / icon-rail state is the user's choice and is never changed here.
 * Returns the click handler to put on the drawer's link containers (onClickCapture).
 */
export function useCloseMobileSidebarOnNavigate() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const { pathname, search } = useLocation();
  const target = `${pathname}${search}`;
  const lastTarget = useRef(target);

  useEffect(() => {
    if (lastTarget.current === target) return;
    lastTarget.current = target;
    if (isMobile) setOpenMobile(false);
  }, [target, isMobile, setOpenMobile]);

  return useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (!isMobile || !openMobile) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab / window
      const link = (e.target as Element | null)?.closest?.("a[href]");
      if (link && e.currentTarget.contains(link)) setOpenMobile(false);
    },
    [isMobile, openMobile, setOpenMobile],
  );
}
