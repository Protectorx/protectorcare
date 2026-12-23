import { useEffect, useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { ArrowRight, Calculator, Search } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QuickCategoryButtons } from "@/components/public/ndis-tools/pickers";
import { PriceListError, PriceListLoading, PriceListNotice } from "@/components/public/ndis-tools/PriceListNotice";
import { usePriceCatalogue } from "@/components/public/ndis-tools/usePriceCatalogue";
import { formatDollars } from "@/lib/ndis-budget-calculator";
import {
  formatCalendarDate,
  priceFor,
  priceListOf,
  QUICK_CATEGORIES,
  searchCatalogue,
  unitLabel,
  type CatalogueItem,
  type PriceCatalogue,
  type QuickCategory,
} from "@/lib/ndis-price-catalogue";

const PAGE = 50;

const TITLE = "NDIS price search";
const DESCRIPTION =
  "Look up any NDIS support item by number, name or keyword and compare its national, remote and very remote price limits from the current Support Catalogue.";

function isQuick(v: string | null): v is QuickCategory {
  return QUICK_CATEGORIES.some((q) => q.value === v);
}

function Price({ item, value }: { item: CatalogueItem; value: number | null }) {
  if (value != null) return <span className="tabular-nums">{formatDollars(value)}</span>;
  return <span className="text-muted-foreground">{item.quotable ? "Quote" : "No limit"}</span>;
}

function ItemMeta({ item, catalogue }: { item: CatalogueItem; catalogue: PriceCatalogue }) {
  const list = priceListOf(catalogue, item);
  const category = catalogue.categories[item.category ?? ""];
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      <span className="font-mono text-foreground/80">{item.itemNumber}</span>
      {category && <> · {category}</>}
      {item.registrationGroup && <> · Registration group {item.registrationGroup}</>}
      {list && item.effectiveFrom !== list.effectiveFrom && <> · In effect from {formatCalendarDate(item.effectiveFrom)}</>}
    </p>
  );
}

export default function NdisPriceSearch() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const [quick, setQuick] = useState<QuickCategory | null>(() => {
    const c = params.get("category");
    return isQuick(c) ? c : null;
  });
  const [shown, setShown] = useState(PAGE);
  const inputId = useId();
  const { catalogue, isLoading, isError, refetch } = usePriceCatalogue();

  // Keep the search in the address, so a search can be bookmarked or shared.
  useEffect(() => {
    const next = new URLSearchParams();
    if (query.trim()) next.set("q", query.trim());
    if (quick) next.set("category", quick);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
    setShown(PAGE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, quick]);

  const results = useMemo(() => (catalogue ? searchCatalogue(catalogue, query, quick) : []), [catalogue, query, quick]);
  const visible = results.slice(0, shown);
  const searching = Boolean(query.trim() || quick);

  return (
    <PublicLayout>
      <Helmet>
        <title>{TITLE} — Protector &amp; Care</title>
        <meta name="description" content={DESCRIPTION} />
        <link rel="canonical" href="https://prtcas.com.au/ndis/price-search" />
      </Helmet>

      <div className="mx-auto max-w-6xl px-4 py-14">
        <header className="max-w-3xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">NDIS</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{TITLE}</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Every support item in the NDIS Support Catalogue, with its price limit for national, remote and very remote
            areas side by side. Search by item number, by name, or by any word in the description.
          </p>
        </header>

        <div className="mt-8">
          {isLoading ? (
            <PriceListLoading />
          ) : isError || !catalogue ? (
            <PriceListError onRetry={() => void refetch()} />
          ) : (
            <PriceListNotice catalogue={catalogue} />
          )}
        </div>

        <section aria-label="Search the price list" className="mt-8">
          <label htmlFor={inputId} className="text-sm font-medium">Search support items</label>
          <div className="relative mt-2 max-w-2xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id={inputId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. 01_011_0107_1_1, physiotherapy, or sunday self-care"
              className="h-11 pl-9 text-base"
              autoComplete="off"
            />
          </div>
          <QuickCategoryButtons value={quick} onChange={setQuick} className="mt-4" />
        </section>

        {catalogue && (
          <section aria-labelledby="results-heading" className="mt-8">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="results-heading" className="text-xl font-semibold tracking-tight">
                {searching ? "Matching items" : "All items"}
              </h2>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {results.length === 0
                  ? "No items match"
                  : `Showing ${visible.length.toLocaleString("en-AU")} of ${results.length.toLocaleString("en-AU")} items`}
              </p>
            </div>

            {results.length === 0 ? (
              <p className="mt-4 rounded-lg border border-border bg-secondary/30 p-6 text-sm text-foreground/80">
                Nothing in the catalogue matches that search. Try fewer words, part of an item number (such as
                <span className="font-mono"> 15_</span>), or clear the category.
              </p>
            ) : (
              <>
                {/* Wide screens: a table */}
                <div className="mt-4 hidden overflow-x-auto rounded-lg border border-border md:block">
                  <table className="w-full text-sm">
                    <caption className="sr-only">
                      Price limits per unit, in Australian dollars, for national, remote and very remote areas
                    </caption>
                    <thead className="bg-secondary/50 text-left">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-semibold">Support item</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Unit</th>
                        <th scope="col" className="px-4 py-3 text-right font-semibold">National</th>
                        <th scope="col" className="px-4 py-3 text-right font-semibold">Remote</th>
                        <th scope="col" className="px-4 py-3 text-right font-semibold">Very remote</th>
                        <th scope="col" className="px-4 py-3"><span className="sr-only">Calculator</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {visible.map((item) => (
                        <tr key={item.itemNumber} className="align-top hover:bg-secondary/20">
                          <th scope="row" className="px-4 py-3 text-left font-normal">
                            <span className="font-medium">{item.itemName}</span>
                            <ItemMeta item={item} catalogue={catalogue} />
                          </th>
                          <td className="px-4 py-3 capitalize">{unitLabel(item.unit)}</td>
                          <td className="px-4 py-3 text-right"><Price item={item} value={priceFor(item, "national")} /></td>
                          <td className="px-4 py-3 text-right"><Price item={item} value={priceFor(item, "remote")} /></td>
                          <td className="px-4 py-3 text-right"><Price item={item} value={priceFor(item, "very_remote")} /></td>
                          <td className="px-4 py-3 text-right">
                            <Link
                              to={`/ndis/plan-budget-calculator?item=${encodeURIComponent(item.itemNumber)}`}
                              className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-medium text-primary underline-offset-4 hover:underline"
                              aria-label={`Add ${item.itemName} to the budget calculator`}
                            >
                              <Calculator className="h-4 w-4" aria-hidden="true" /> Budget
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Small screens: one card per item */}
                <ul className="mt-4 space-y-3 md:hidden">
                  {visible.map((item) => (
                    <li key={item.itemNumber} className="rounded-lg border border-border bg-card p-4">
                      <p className="font-medium leading-snug">{item.itemName}</p>
                      <ItemMeta item={item} catalogue={catalogue} />
                      <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                        {([["National", priceFor(item, "national")], ["Remote", priceFor(item, "remote")], ["Very remote", priceFor(item, "very_remote")]] as const).map(([label, value]) => (
                          <div key={label} className="rounded-md bg-secondary/40 p-2">
                            <dt className="text-xs text-muted-foreground">{label}</dt>
                            <dd className="mt-0.5 font-semibold"><Price item={item} value={value} /></dd>
                          </div>
                        ))}
                      </dl>
                      <div className="mt-3 flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">Per {unitLabel(item.unit)}</span>
                        <Link
                          to={`/ndis/plan-budget-calculator?item=${encodeURIComponent(item.itemNumber)}`}
                          className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                          aria-label={`Add ${item.itemName} to the budget calculator`}
                        >
                          <Calculator className="h-4 w-4" aria-hidden="true" /> Add to budget
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>

                {visible.length < results.length && (
                  <div className="mt-6 text-center">
                    <Button variant="outline" onClick={() => setShown((n) => n + PAGE)}>
                      Show {Math.min(PAGE, results.length - visible.length)} more
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        <section aria-labelledby="about-heading" className="mt-12 grid gap-6 md:grid-cols-2">
          <div className="rounded-lg border border-border bg-card p-6">
            <h2 id="about-heading" className="text-lg font-semibold">Reading these prices</h2>
            <ul className="mt-3 space-y-2 text-sm text-foreground/90">
              <li>A price limit is the most that can be charged for one unit of a support (an hour, an item, a day). Providers can agree to charge less.</li>
              <li>Limits bind NDIA-managed and plan-managed funding. If you self-manage, you have more flexibility on price.</li>
              <li>"Quote" means the catalogue sets no limit and the price is agreed with the provider; "No limit" means the item has no national price limit.</li>
              <li>Some supports have a separate item for each time of day or day of the week, or for telehealth, travel and cancellations.</li>
            </ul>
          </div>
          <div className="rounded-lg border border-primary/20 bg-primary/5 p-6">
            <h2 className="text-lg font-semibold">Plan what your budget covers</h2>
            <p className="mt-2 text-sm text-foreground/90">
              Put these prices to work: add your plan budgets and the supports you use, and see whether the funding
              lasts, or how many hours a budget buys.
            </p>
            <Button asChild className="mt-4">
              <Link to="/ndis/plan-budget-calculator">
                Open the budget calculator <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}
