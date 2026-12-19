import { useId, useMemo, useState } from "react";
import { Search, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatDollars } from "@/lib/ndis-budget-calculator";
import {
  priceFor,
  QUICK_CATEGORIES,
  REGIONS,
  searchCatalogue,
  unitLabel,
  type CatalogueItem,
  type NdisRegion,
  type PriceCatalogue,
  type QuickCategory,
} from "@/lib/ndis-price-catalogue";

/** National, remote or very remote: a group of radio buttons drawn as one control. */
export function RegionPicker({ value, onChange, className }: { value: NdisRegion; onChange: (r: NdisRegion) => void; className?: string }) {
  const name = useId();
  return (
    <fieldset className={className}>
      <legend className="text-sm font-medium">Region</legend>
      <div className="mt-2 inline-flex rounded-md border border-input bg-background p-1">
        {REGIONS.map((r) => (
          <label
            key={r.value}
            className={cn(
              "relative cursor-pointer rounded px-3 py-2 text-sm font-medium transition focus-within:ring-2 focus-within:ring-ring",
              value === r.value ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:bg-accent",
            )}
          >
            <input
              type="radio"
              name={name}
              value={r.value}
              checked={value === r.value}
              onChange={() => onChange(r.value)}
              className="sr-only"
            />
            {r.label}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Remote prices apply in areas rated MMM 6 and very remote prices in MMM 7 areas, under the Modified Monash Model the NDIA uses.
      </p>
    </fieldset>
  );
}

/** Quick-category buttons: each narrows a search; pressing the pressed one clears it. */
export function QuickCategoryButtons({
  value,
  onChange,
  className,
}: {
  value: QuickCategory | null;
  onChange: (q: QuickCategory | null) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Quick categories" className={cn("flex flex-wrap gap-2", className)}>
      {QUICK_CATEGORIES.map((q) => {
        const pressed = value === q.value;
        return (
          <button
            key={q.value}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(pressed ? null : q.value)}
            className={cn(
              "min-h-9 rounded-full border px-3 py-1.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              pressed ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground/80 hover:border-primary/40 hover:text-foreground",
            )}
          >
            {q.label}
          </button>
        );
      })}
    </div>
  );
}

/** Find a catalogue item by number, name or keyword and choose it. */
export function ItemPicker({
  catalogue,
  region,
  onPick,
  label = "Find a support",
  actionLabel = "Add",
}: {
  catalogue: PriceCatalogue;
  region: NdisRegion;
  onPick: (item: CatalogueItem) => void;
  label?: string;
  actionLabel?: string;
}) {
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [quick, setQuick] = useState<QuickCategory | null>(null);
  const results = useMemo(
    () => (query.trim() || quick ? searchCatalogue(catalogue, query, quick).slice(0, 8) : []),
    [catalogue, query, quick],
  );
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <label htmlFor={inputId} className="text-sm font-medium">{label}</label>
      <div className="relative mt-2">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id={inputId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Item number, name or keyword, e.g. 01_011 or self-care saturday"
          className="pl-9"
          autoComplete="off"
        />
      </div>
      <QuickCategoryButtons value={quick} onChange={setQuick} className="mt-3" />
      {(query.trim() || quick) && (
        <div className="mt-3">
          <p className="sr-only" aria-live="polite">{results.length ? `${results.length} matches shown` : "No matches"}</p>
          {results.length === 0 ? (
            <p className="text-sm text-muted-foreground">No catalogue items match. Try fewer words, or an item number.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {results.map((item) => {
                const price = priceFor(item, region);
                return (
                  <li key={item.itemNumber} className="flex items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium leading-snug">{item.itemName}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <span className="font-mono">{item.itemNumber}</span> ·{" "}
                        {price != null ? `${formatDollars(price)} per ${unitLabel(item.unit)}` : item.quotable ? "Priced by quote" : "No price limit"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(item);
                        setQuery("");
                        setQuick(null);
                      }}
                      className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md border border-primary/30 px-3 text-sm font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`${actionLabel} ${item.itemName} (${item.itemNumber})`}
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" /> {actionLabel}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
