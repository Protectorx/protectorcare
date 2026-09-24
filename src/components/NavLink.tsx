import { NavLink as RouterNavLink, NavLinkProps, useLocation } from "react-router-dom";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

interface NavLinkCompatProps extends Omit<NavLinkProps, "className"> {
  className?: string;
  activeClassName?: string;
  pendingClassName?: string;
  /**
   * Every destination in the same nav. When supplied, this link is active only when its route
   * is the LONGEST one covering the current path — so `/settings` stops highlighting alongside
   * `/settings/integrations`. Without it, react-router's plain prefix match is used.
   */
  siblingRoutes?: string[];
}

/** `"/settings/integrations?dev_bypass=true"` → `"/settings/integrations"` (no query, no trailing slash). */
export function navRoutePath(to: string): string {
  const path = String(to ?? "").split("?")[0].split("#")[0];
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** A route "covers" a path when the path is the route itself or sits underneath it. */
function covers(route: string, pathname: string): boolean {
  return pathname === route || pathname.startsWith(route.endsWith("/") ? route : route + "/");
}

/**
 * True when `route` is the best (longest) match for `pathname` among `candidates`.
 *
 * Plain prefix matching lights up every ancestor link at once — on `/settings/integrations`
 * both "Settings & Admin" and "Integrations" looked selected. Longest-match leaves exactly one
 * active, while still keeping a parent active on its own deeper pages (`/client-management/x`).
 */
export function isBestNavMatch(pathname: string, route: string, candidates: string[]): boolean {
  const target = navRoutePath(route);
  const path = navRoutePath(pathname);
  if (!covers(target, path)) return false;
  const longest = candidates
    .map(navRoutePath)
    .filter((c) => covers(c, path))
    .reduce((best, c) => (c.length > best.length ? c : best), "");
  return longest === target;
}

const NavLink = forwardRef<HTMLAnchorElement, NavLinkCompatProps>(
  ({ className, activeClassName, pendingClassName, to, siblingRoutes, end, ...props }, ref) => {
    const { pathname } = useLocation();
    // When siblings are known, force react-router to exact matching for every link that is NOT
    // the longest match. `end` then makes isActive false for the losers (their path is strictly
    // shorter than the current one) while the winner keeps prefix matching — so isActive,
    // aria-current and the active class all agree on one item.
    const resolvedEnd =
      siblingRoutes && siblingRoutes.length > 0 && typeof to === "string"
        ? !isBestNavMatch(pathname, to, siblingRoutes)
        : end;
    return (
      <RouterNavLink
        ref={ref}
        to={to}
        end={resolvedEnd}
        className={({ isActive, isPending }) =>
          cn(className, isActive && activeClassName, isPending && pendingClassName)
        }
        {...props}
      />
    );
  },
);

NavLink.displayName = "NavLink";

export { NavLink };
