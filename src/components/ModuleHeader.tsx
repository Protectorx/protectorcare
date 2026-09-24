// ModuleHeader — the one page header for every module page.
//
// Port of the Modernist canonical header (handoff/design/modernist-ports/ops-inbox.html →
// src/pages/OpsInbox.tsx): optional uppercase kicker, Archivo-800 title with a mono icon,
// a muted description capped at 74ch, and the page's actions right-aligned on the same row.
// Flat, radius 0, semantic tokens only. Pages keep their own <Helmet> title; this is the
// visible header only.
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import { MODULE_REGISTRY } from "@/lib/modules";
import { cn } from "@/lib/utils";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

export interface ModuleHeaderCrumb {
  label: ReactNode;
  /** Route to link to. The last crumb (or any crumb without `to`) renders as plain text. */
  to?: string;
}

export interface ModuleHeaderProps {
  /** Page title. Falls back to the registry module's name when `moduleId` resolves and title is omitted. */
  title?: ReactNode;
  /** One-line purpose statement under the title (string → <p>, anything else → <div>). */
  description?: ReactNode;
  /** Uppercase eyebrow above the title (Modernist h6 kicker), e.g. "Exception-only administration". */
  kicker?: ReactNode;
  /** Buttons / selects / dialogs that belong to the page. Rendered right-aligned, wrapping under the title on narrow screens. */
  actions?: ReactNode;
  /** Optional trail rendered above the title. */
  breadcrumbs?: ModuleHeaderCrumb[];
  /** MODULE_REGISTRY id — supplies the icon (and the title fallback) without re-importing the lucide icon. */
  moduleId?: string;
  /** Explicit icon; wins over `moduleId`. */
  icon?: LucideIcon;
  /** Extra classes for the icon (mono by default; use a severity token such as `text-destructive` only when the module is about that severity). */
  iconClassName?: string;
  /** Inline badges/tags rendered right after the title text (e.g. category or plan badges). */
  meta?: ReactNode;
  /** Heading level. Pages use the default h1; nested section headers may pass h2. */
  as?: "h1" | "h2";
  className?: string;
}

export function ModuleHeader({
  title,
  description,
  kicker,
  actions,
  breadcrumbs,
  moduleId,
  icon,
  iconClassName,
  meta,
  as: Heading = "h1",
  className,
}: ModuleHeaderProps) {
  const mod = moduleId ? MODULE_REGISTRY.find((m) => m.id === moduleId) : undefined;
  const Icon = icon ?? mod?.icon;
  const heading = title ?? mod?.name;

  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="min-w-0">
        {breadcrumbs && breadcrumbs.length > 0 && (
          <Breadcrumb className="mb-1">
            <BreadcrumbList className="text-xs">
              {breadcrumbs.map((crumb, i) => {
                const last = i === breadcrumbs.length - 1;
                return (
                  <BreadcrumbItem key={i}>
                    {crumb.to && !last ? (
                      <BreadcrumbLink asChild><Link to={crumb.to}>{crumb.label}</Link></BreadcrumbLink>
                    ) : (
                      <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                    )}
                    {!last && <BreadcrumbSeparator />}
                  </BreadcrumbItem>
                );
              })}
            </BreadcrumbList>
          </Breadcrumb>
        )}
        {kicker && (
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-primary mb-1">{kicker}</p>
        )}
        <Heading className="text-2xl font-extrabold tracking-tight flex flex-wrap items-center gap-2">
          {Icon && <Icon className={cn("h-6 w-6 shrink-0", iconClassName)} aria-hidden="true" />}
          <span>{heading}</span>
          {meta}
        </Heading>
        {description != null && description !== false && (
          typeof description === "string" ? (
            <p className="text-sm text-muted-foreground max-w-[74ch]">{description}</p>
          ) : (
            <div className="text-sm text-muted-foreground max-w-[74ch]">{description}</div>
          )
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export default ModuleHeader;
