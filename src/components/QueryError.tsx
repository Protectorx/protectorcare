import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { queryErrorMessage } from "@/lib/query-errors";

/**
 * Shown in place of a list/table when its query failed — never an empty state pretending there
 * is nothing to approve, bill, pay or report. Pair the query with `meta: { errorInline: true }`.
 */
export function QueryError({
  what, error, onRetry, retrying, compact = false,
}: {
  what: string;
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      className={compact
        ? "flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        : "flex flex-col items-center justify-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-10 text-center"}
    >
      <AlertTriangle className={compact ? "mt-0.5 h-4 w-4 shrink-0 text-destructive" : "h-8 w-8 text-destructive"} />
      <div className={compact ? "flex-1" : "max-w-md"}>
        <p className="font-medium text-destructive">Couldn&apos;t load {what}</p>
        <p className="mt-1 text-sm text-muted-foreground">{queryErrorMessage(error)}</p>
        <p className="mt-1 text-xs text-muted-foreground">This is a loading error, not an empty list.</p>
      </div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
          <RefreshCw className={`mr-1 h-4 w-4 ${retrying ? "animate-spin" : ""}`} />
          {retrying ? "Retrying…" : "Try again"}
        </Button>
      )}
    </div>
  );
}
