import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

interface StubBannerProps {
  /** Optional title — defaults to "Preview / Stub" */
  title?: string;
  /** Optional message — defaults to a generic stub notice */
  message?: string;
  /** Optional className for layout overrides */
  className?: string;
}

/**
 * StubBanner — visible notice that a page/feature is a placeholder or
 * preview implementation and not yet wired to production data/logic.
 *
 * Use on any page that mocks data, lacks backend wiring, or is
 * under active construction so users aren't misled about readiness.
 */
export function StubBanner({
  title = "Preview / Stub",
  message = "This screen is a placeholder. Functionality and data shown here are not production-ready and may change.",
  className,
}: StubBannerProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm",
        className,
      )}
    >
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning-emphasis" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-semibold text-foreground">{title}</p>
        <p className="text-muted-foreground">{message}</p>
      </div>
    </div>
  );
}

export default StubBanner;
