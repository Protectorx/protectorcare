import { Link } from "react-router-dom";
import { FileText, AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCalendarDate, NDIA_PRICING_URL, type PriceCatalogue } from "@/lib/ndis-price-catalogue";

/** Which price list the page's figures come from: version, the date it took effect, its source document, and the
 *  day the prices were read for. */
export function PriceListNotice({ catalogue }: { catalogue: PriceCatalogue }) {
  return (
    <section
      aria-label="Price list used"
      className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm print:border-border print:bg-transparent"
    >
      <div className="flex gap-3">
        <FileText className="mt-0.5 h-5 w-5 shrink-0 text-primary print:hidden" aria-hidden="true" />
        <div className="space-y-1">
          {catalogue.priceLists.length === 0 ? (
            <p className="font-medium">No price list is in effect today.</p>
          ) : (
            catalogue.priceLists.map((l) => (
              <p key={`${l.version}|${l.source}`}>
                <span className="font-semibold">NDIS Support Catalogue {l.version}</span>, in effect from{" "}
                {formatCalendarDate(l.effectiveFrom)} ({l.items.toLocaleString("en-AU")} items). Source document:{" "}
                <span className="italic">{l.source}</span>.
              </p>
            ))
          )}
          <p className="text-muted-foreground">
            Prices shown are the limits in effect on {formatCalendarDate(catalogue.asOf)}. The NDIA publishes the
            current Pricing Arrangements and Support Catalogue on{" "}
            <a href={NDIA_PRICING_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline">
              ndis.gov.au
            </a>
            .
          </p>
        </div>
      </div>
    </section>
  );
}

export function PriceListLoading() {
  return (
    <div role="status" className="flex items-center gap-2 rounded-lg border border-border p-4 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading the current NDIS price list…
    </div>
  );
}

export function PriceListError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <span>
          We couldn't load the NDIS price list just now. Please try again in a moment, or{" "}
          <Link to="/contact" className="font-medium text-primary underline">talk to us</Link> and our team will walk
          you through prices and your budget.
        </span>
      </p>
      <Button variant="outline" size="sm" className="shrink-0" onClick={onRetry}>Try again</Button>
    </div>
  );
}
