import type { ReactNode } from "react";
import { Info } from "lucide-react";

/**
 * Says that a list shows only part of what there is: a list reads at most a set number of rows (SEC4,
 * `src/lib/paged-query.ts`), and anything worked out from it (totals, an export) covers those rows only.
 */
export function RowCapNotice({ children }: { children: ReactNode }) {
  return (
    <p role="status" data-testid="row-cap-notice" className="flex items-start gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
