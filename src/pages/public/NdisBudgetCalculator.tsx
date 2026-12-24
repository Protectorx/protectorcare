import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { AlertTriangle, CheckCircle2, CircleAlert, Plus, Printer, RotateCcw, Search, Trash2 } from "lucide-react";
import { PublicLayout } from "@/components/public/PublicLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ItemPicker, RegionPicker } from "@/components/public/ndis-tools/pickers";
import { PriceListError, PriceListLoading, PriceListNotice } from "@/components/public/ndis-tools/PriceListNotice";
import { usePriceCatalogue } from "@/components/public/ndis-tools/usePriceCatalogue";
import { cn } from "@/lib/utils";
import {
  BUDGET_PRESETS,
  defaultBudgetFor,
  formatCents,
  formatDollars,
  formatNumber,
  FREQUENCIES,
  hoursAndMinutes,
  summariseBudget,
  supportCostCents,
  totalUnits,
  whatBudgetBuys,
  type BudgetStatus,
  type BudgetSummary,
  type Frequency,
} from "@/lib/ndis-budget-calculator";
import {
  formatCalendarDate,
  isHourly,
  priceFor,
  priceListOf,
  regionLabel,
  splitVariant,
  unitLabel,
  type CatalogueItem,
  type ItemFamilies,
  type NdisRegion,
  type PriceCatalogue,
} from "@/lib/ndis-price-catalogue";

// ── State ────────────────────────────────────────────────────────────────────────────────────────────────────────

type Basis = "whole" | "remaining";
type Mode = "plan" | "reverse";
type Spread = Exclude<Frequency, "once">;

interface Budget {
  id: string;
  preset: string | null; // a BUDGET_PRESETS key, or null for a budget the person names
  name: string;
  amount: string;
  basis: Basis;
}

interface Line {
  id: string;
  budgetId: string;
  itemNumber: string;
  customRate: string; // "" = the price limit
  quantity: string;
  frequency: Frequency;
  months: string;
}

interface Reverse {
  budget: string;
  itemNumber: string | null;
  customRate: string;
  sessionLength: string;
  months: string;
  frequency: Spread;
}

interface Saved {
  mode: Mode;
  region: NdisRegion;
  months: string;
  budgets: Budget[];
  lines: Line[];
  notes: string;
  reverse: Reverse;
}

const STORAGE_KEY = "pc.ndis-budget-calculator.v1";
const newId = () => Math.random().toString(36).slice(2, 10);

const initialState = (): Saved => ({
  mode: "plan",
  region: "national",
  months: "12",
  budgets: [{ id: newId(), preset: "core", name: "Core supports", amount: "", basis: "whole" }],
  lines: [],
  notes: "",
  reverse: { budget: "", itemNumber: null, customRate: "", sessionLength: "", months: "12", frequency: "weekly" },
});

/** What this tab saved earlier: kept for the tab only (sessionStorage), so nothing stays on a shared computer once
 *  the tab is closed. Anything malformed starts afresh. */
function loadSaved(): Saved {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState();
    const s = JSON.parse(raw) as Partial<Saved>;
    const base = initialState();
    if (!Array.isArray(s.budgets) || !Array.isArray(s.lines)) return base;
    return {
      ...base,
      ...s,
      region: s.region === "remote" || s.region === "very_remote" ? s.region : "national",
      mode: s.mode === "reverse" ? "reverse" : "plan",
      reverse: { ...base.reverse, ...(s.reverse ?? {}) },
    } as Saved;
  } catch {
    return initialState();
  }
}

const num = (s: string): number => {
  const n = Number(String(s).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : Number.NaN;
};

// ── Figures for one support ──────────────────────────────────────────────────────────────────────────────────────

interface LineFigures {
  item: CatalogueItem | undefined;
  limit: number | null;
  rate: number | null;
  aboveLimit: boolean;
  units: number;
  costCents: number;
  dayType: string;
}

function dayTypeOf(item: CatalogueItem | undefined): string {
  if (!item) return "";
  return splitVariant(item.itemName).variant ?? "Same price any day";
}

function figuresFor(line: Line, byNumber: Map<string, CatalogueItem>, region: NdisRegion): LineFigures {
  const item = byNumber.get(line.itemNumber);
  const limit = item ? priceFor(item, region) : null;
  const custom = line.customRate.trim() === "" ? null : num(line.customRate);
  const rate = custom != null && custom > 0 ? custom : limit;
  const quantity = num(line.quantity);
  const months = num(line.months);
  const ok = item != null && rate != null && rate > 0;
  return {
    item,
    limit,
    rate,
    aboveLimit: limit != null && custom != null && custom > limit,
    units: ok ? totalUnits({ quantity, frequency: line.frequency, months }) : 0,
    costCents: ok ? supportCostCents({ rate: rate!, quantity, frequency: line.frequency, months }) : 0,
    dayType: dayTypeOf(item),
  };
}

const STATUS: Record<BudgetStatus, { label: string; className: string; Icon: typeof CheckCircle2 }> = {
  over: { label: "Over budget", className: "bg-destructive/10 text-destructive border-destructive/30", Icon: AlertTriangle },
  near: { label: "Close to the limit", className: "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-100", Icon: CircleAlert },
  within: { label: "Within budget", className: "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-100", Icon: CheckCircle2 },
};

function StatusBadge({ status }: { status: BudgetStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold", s.className)}>
      <s.Icon className="h-3.5 w-3.5" aria-hidden="true" /> {s.label}
    </span>
  );
}

function Provenance({ catalogue, item, region, dayType }: { catalogue: PriceCatalogue; item?: CatalogueItem; region: NdisRegion; dayType: string }) {
  if (!item) return null;
  const list = priceListOf(catalogue, item);
  return (
    <p className="text-xs text-muted-foreground">
      Price list {list?.version ?? item.version} · {regionLabel(region)} · {dayType}
    </p>
  );
}

const fieldClass =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

function Field({ label, children, hint, htmlFor }: { label: string; children: React.ReactNode; hint?: React.ReactNode; htmlFor: string }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="text-sm font-medium">{label}</label>
      <div className="mt-1.5">{children}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

function MoneyInput({ id, value, onChange, placeholder, ...rest }: { id: string; value: string; onChange: (v: string) => void; placeholder?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden="true">$</span>
      <Input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-7 tabular-nums" {...rest} />
    </div>
  );
}

// ── One support ──────────────────────────────────────────────────────────────────────────────────────────────────

function SupportCard({
  line,
  figures,
  budgets,
  families,
  catalogue,
  region,
  onChange,
  onRemove,
}: {
  line: Line;
  figures: LineFigures;
  budgets: Budget[];
  families: ItemFamilies;
  catalogue: PriceCatalogue;
  region: NdisRegion;
  onChange: (patch: Partial<Line>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const { item } = figures;
  if (!item) {
    return (
      <li className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
        <span>
          Item <span className="font-mono">{line.itemNumber}</span> is not in the current price list, so it is left out of the estimate.
        </span>
        <Button variant="ghost" size="sm" onClick={onRemove}>Remove</Button>
      </li>
    );
  }
  const variants = families.variantsOf(item);
  const split = splitVariant(item.itemName);
  const hourly = isHourly(item.unit);
  const unitPlural = unitLabel(item.unit, true);
  const once = line.frequency === "once";
  return (
    <li className="rounded-lg border border-border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold leading-snug">{variants.length > 1 ? split.base : item.itemName}</h3>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{item.itemNumber}</p>
        </div>
        <Button variant="ghost" size="icon" onClick={onRemove} aria-label={`Remove ${item.itemName}`}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Paid from" htmlFor={`${id}-budget`}>
          <select id={`${id}-budget`} className={fieldClass} value={line.budgetId} onChange={(e) => onChange({ budgetId: e.target.value })}>
            {budgets.map((b) => (
              <option key={b.id} value={b.id}>{b.name || "Unnamed budget"}</option>
            ))}
          </select>
        </Field>
        {variants.length > 1 && (
          <Field label={split.kind === "day" ? "Day type or time" : "How it is delivered"} htmlFor={`${id}-variant`}>
            <select
              id={`${id}-variant`}
              className={fieldClass}
              value={item.itemNumber}
              onChange={(e) => onChange({ itemNumber: e.target.value, customRate: "" })}
            >
              {variants.map((v) => {
                const p = priceFor(v, region);
                return (
                  <option key={v.itemNumber} value={v.itemNumber}>
                    {splitVariant(v.itemName).variant} {p != null ? `(${formatDollars(p)})` : ""}
                  </option>
                );
              })}
            </select>
          </Field>
        )}
        <Field
          label={`Rate per ${unitLabel(item.unit)}`}
          htmlFor={`${id}-rate`}
          hint={
            figures.limit != null ? (
              <>Price limit {formatDollars(figures.limit)} ({regionLabel(region)}). Change it if your provider charges less.</>
            ) : (
              <>{item.quotable ? "Priced by quote: enter the rate you were quoted." : "This item has no price limit: enter the rate you expect to pay."}</>
            )
          }
        >
          <MoneyInput
            id={`${id}-rate`}
            value={line.customRate}
            onChange={(v) => onChange({ customRate: v })}
            placeholder={figures.limit != null ? figures.limit.toFixed(2) : "Enter a rate"}
            aria-invalid={figures.aboveLimit || undefined}
          />
        </Field>
        <Field label={hourly ? "Hours each time" : `${unitPlural[0].toUpperCase()}${unitPlural.slice(1)} each time`} htmlFor={`${id}-qty`}>
          <Input id={`${id}-qty`} inputMode="decimal" value={line.quantity} onChange={(e) => onChange({ quantity: e.target.value })} className="tabular-nums" />
        </Field>
        <Field label="How often" htmlFor={`${id}-freq`}>
          <select id={`${id}-freq`} className={fieldClass} value={line.frequency} onChange={(e) => onChange({ frequency: e.target.value as Frequency })}>
            {FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </Field>
        {!once && (
          <Field label="For how many months" htmlFor={`${id}-months`}>
            <Input id={`${id}-months`} inputMode="decimal" value={line.months} onChange={(e) => onChange({ months: e.target.value })} className="tabular-nums" />
          </Field>
        )}
      </div>

      {figures.aboveLimit && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-md bg-destructive/10 p-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          That rate is above the price limit of {formatDollars(figures.limit!)}. Plan-managed and NDIA-managed funding cannot pay more than the limit.
        </p>
      )}

      <div className="mt-4 flex flex-col gap-1 border-t border-border pt-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          {figures.rate != null && figures.rate > 0 ? (
            <p className="text-sm text-foreground/80">
              {formatNumber(figures.units)} {figures.units === 1 ? unitLabel(item.unit) : unitPlural} × {formatDollars(figures.rate)}
              {figures.rate === figures.limit ? " (price limit)" : " (your rate)"}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Enter a rate to include this support.</p>
          )}
          <Provenance catalogue={catalogue} item={item} region={region} dayType={figures.dayType} />
        </div>
        <p className="text-lg font-semibold tabular-nums">{formatCents(figures.costCents)}</p>
      </div>
    </li>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const TITLE = "NDIS plan budget calculator";
const DESCRIPTION =
  "Estimate what your NDIS supports will cost against each plan budget, using the current NDIS price limits for your region, or work out how many hours a budget buys.";

export default function NdisBudgetCalculator() {
  const [state, setState] = useState<Saved>(loadSaved);
  const [params, setParams] = useSearchParams();
  const { catalogue, byNumber, families, isLoading, isError, refetch } = usePriceCatalogue();
  const ids = useId();
  const added = useRef(false);

  useEffect(() => {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* storage full or blocked: the calculator still works, it just won't survive a reload */
    }
  }, [state]);

  const update = (patch: Partial<Saved>) => setState((s) => ({ ...s, ...patch }));
  const setReverse = (patch: Partial<Reverse>) => setState((s) => ({ ...s, reverse: { ...s.reverse, ...patch } }));
  const setBudget = (id: string, patch: Partial<Budget>) =>
    setState((s) => ({ ...s, budgets: s.budgets.map((b) => (b.id === id ? { ...b, ...patch } : b)) }));
  const setLine = (id: string, patch: Partial<Line>) =>
    setState((s) => ({ ...s, lines: s.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));

  const addSupport = (item: CatalogueItem) =>
    setState((s) => {
      const budget = defaultBudgetFor(s.budgets, item.category);
      return {
        ...s,
        mode: "plan",
        lines: [
          ...s.lines,
          {
            id: newId(),
            budgetId: budget?.id ?? "",
            itemNumber: item.itemNumber,
            customRate: "",
            quantity: "1",
            frequency: "weekly",
            months: s.months || "12",
          },
        ],
      };
    });

  // `?item=` (from the price search) adds that support once, then leaves the address clean.
  useEffect(() => {
    const wanted = params.get("item");
    if (!wanted || !byNumber || added.current) return;
    added.current = true;
    const item = byNumber.get(wanted);
    if (item) addSupport(item);
    const next = new URLSearchParams(params);
    next.delete("item");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byNumber]);

  const addBudget = () => {
    const used = new Set(state.budgets.map((b) => b.preset));
    const preset = BUDGET_PRESETS.find((p) => !used.has(p.key));
    update({
      budgets: [...state.budgets, { id: newId(), preset: preset?.key ?? null, name: preset?.name ?? "", amount: "", basis: state.budgets[0]?.basis ?? "whole" }],
    });
  };
  const removeBudget = (id: string) =>
    setState((s) => {
      const budgets = s.budgets.filter((b) => b.id !== id);
      const fallback = budgets[0]?.id ?? "";
      return { ...s, budgets, lines: s.lines.map((l) => (l.budgetId === id ? { ...l, budgetId: fallback } : l)) };
    });

  const figures = useMemo(() => {
    const m = new Map<string, LineFigures>();
    if (byNumber) for (const l of state.lines) m.set(l.id, figuresFor(l, byNumber, state.region));
    return m;
  }, [state.lines, state.region, byNumber]);

  const summaries = useMemo(
    () =>
      state.budgets.map((b) => ({
        budget: b,
        lines: state.lines.filter((l) => l.budgetId === b.id),
        summary: summariseBudget(Math.max(0, num(b.amount) || 0), state.lines.filter((l) => l.budgetId === b.id).map((l) => figures.get(l.id)?.costCents ?? 0)),
      })),
    [state.budgets, state.lines, figures],
  );
  const totals = useMemo(
    () => summariseBudget(summaries.reduce((a, s) => a + s.summary.fundingCents, 0) / 100, summaries.map((s) => s.summary.costCents)),
    [summaries],
  );

  // Reverse mode
  const reverseItem = state.reverse.itemNumber ? byNumber?.get(state.reverse.itemNumber) : undefined;
  const reverseLimit = reverseItem ? priceFor(reverseItem, state.region) : null;
  const reverseCustom = state.reverse.customRate.trim() === "" ? null : num(state.reverse.customRate);
  const reverseRate = reverseCustom != null && reverseCustom > 0 ? reverseCustom : reverseLimit;
  const reverseResult = useMemo(
    () =>
      reverseRate && reverseRate > 0 && num(state.reverse.budget) > 0
        ? whatBudgetBuys({
            budget: num(state.reverse.budget),
            rate: reverseRate,
            sessionLength: num(state.reverse.sessionLength) > 0 ? num(state.reverse.sessionLength) : undefined,
            months: num(state.reverse.months) > 0 ? num(state.reverse.months) : undefined,
            frequency: state.reverse.frequency,
          })
        : null,
    [reverseRate, state.reverse],
  );
  const reverseUnit = reverseItem ? reverseItem.unit : "H";
  const per = ({ weekly: "week", fortnightly: "fortnight", monthly: "month" } as const)[state.reverse.frequency] ?? "week";

  const today = new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });

  return (
    <PublicLayout>
      <Helmet>
        <title>{TITLE} — Protector &amp; Care</title>
        <meta name="description" content={DESCRIPTION} />
        <link rel="canonical" href="https://prtcas.com.au/ndis/plan-budget-calculator" />
      </Helmet>

      <div className="mx-auto max-w-5xl px-4 py-14 print:hidden">
        <header className="max-w-3xl">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">NDIS</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{TITLE}</h1>
          <p className="mt-4 text-lg leading-relaxed text-foreground/80">
            Add your plan budgets and the supports you use, and see whether each budget covers them at the current
            NDIS price limits. Or turn it around and find out how many hours or sessions a budget pays for.
          </p>
          <p className="mt-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>An estimate, not a quote.</strong> Figures use the NDIS price limits; providers may charge less, and
              your plan may have its own rules for some supports. Nothing you enter leaves this browser tab.
            </span>
          </p>
        </header>

        <div className="mt-8">
          {isLoading ? <PriceListLoading /> : isError || !catalogue ? <PriceListError onRetry={() => void refetch()} /> : <PriceListNotice catalogue={catalogue} />}
        </div>

        {catalogue && byNumber && families && (
          <>
            <div className="mt-8 flex flex-col gap-6 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-start sm:gap-10 sm:p-5">
              <RegionPicker value={state.region} onChange={(region) => update({ region })} />
              <div className="max-w-xs">
                <Field
                  label="Months to cover"
                  htmlFor={`${ids}-months`}
                  hint="12 for a full-year plan, or the months left in your plan. New supports start with this."
                >
                  <Input id={`${ids}-months`} inputMode="decimal" value={state.months} onChange={(e) => update({ months: e.target.value })} className="tabular-nums" />
                </Field>
              </div>
            </div>

            <Tabs value={state.mode} onValueChange={(v) => update({ mode: v as Mode })} className="mt-8">
              <TabsList className="grid h-auto w-full grid-cols-2 sm:inline-grid sm:w-auto">
                <TabsTrigger value="plan" className="py-2">Plan my budget</TabsTrigger>
                <TabsTrigger value="reverse" className="py-2">What will a budget buy?</TabsTrigger>
              </TabsList>

              {/* ── Plan my budget ── */}
              <TabsContent value="plan" className="mt-6 space-y-10">
                <section aria-labelledby={`${ids}-budgets`}>
                  <h2 id={`${ids}-budgets`} className="text-xl font-semibold tracking-tight">1. Your plan budgets</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Enter the amount for each budget in your plan: the whole plan amount, or what is left of it.
                  </p>
                  <ul className="mt-4 space-y-3">
                    {state.budgets.map((b, i) => (
                      <li key={b.id} className="grid gap-4 rounded-lg border border-border bg-card p-4 sm:grid-cols-[1.4fr_1fr_auto_auto] sm:items-end">
                        <Field label="Budget" htmlFor={`${ids}-b${i}-name`}>
                          <select
                            id={`${ids}-b${i}-name`}
                            className={fieldClass}
                            value={b.preset ?? "other"}
                            onChange={(e) => {
                              const preset = BUDGET_PRESETS.find((p) => p.key === e.target.value);
                              setBudget(b.id, preset ? { preset: preset.key, name: preset.name } : { preset: null, name: "" });
                            }}
                          >
                            {BUDGET_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                            <option value="other">Other (name it)</option>
                          </select>
                          {b.preset == null && (
                            <Input
                              aria-label="Budget name"
                              className="mt-2"
                              value={b.name}
                              maxLength={80}
                              placeholder="e.g. Stated supports"
                              onChange={(e) => setBudget(b.id, { name: e.target.value })}
                            />
                          )}
                        </Field>
                        <Field label="Amount" htmlFor={`${ids}-b${i}-amount`}>
                          <MoneyInput id={`${ids}-b${i}-amount`} value={b.amount} onChange={(v) => setBudget(b.id, { amount: v })} placeholder="0.00" />
                        </Field>
                        <fieldset>
                          <legend className="text-sm font-medium">This is</legend>
                          <div className="mt-1.5 flex gap-3 text-sm">
                            {(["whole", "remaining"] as const).map((v) => (
                              <label key={v} className="inline-flex min-h-10 items-center gap-1.5">
                                <input type="radio" name={`${ids}-b${i}-basis`} checked={b.basis === v} onChange={() => setBudget(b.id, { basis: v })} />
                                {v === "whole" ? "Whole plan" : "What is left"}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => removeBudget(b.id)}
                          disabled={state.budgets.length === 1}
                          aria-label={`Remove the ${b.name || "unnamed"} budget`}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button variant="outline" className="mt-3" onClick={addBudget}>
                    <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Add a budget
                  </Button>
                </section>

                <section aria-labelledby={`${ids}-supports`}>
                  <h2 id={`${ids}-supports`} className="text-xl font-semibold tracking-tight">2. Your supports</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Find each support in the price list, then say how much you use and how often.
                  </p>
                  <div className="mt-4">
                    <ItemPicker catalogue={catalogue} region={state.region} onPick={addSupport} />
                  </div>
                  {state.lines.length > 0 && (
                    <ul className="mt-4 space-y-4">
                      {state.lines.map((l) => (
                        <SupportCard
                          key={l.id}
                          line={l}
                          figures={figures.get(l.id) ?? figuresFor(l, byNumber, state.region)}
                          budgets={state.budgets}
                          families={families}
                          catalogue={catalogue}
                          region={state.region}
                          onChange={(patch) => setLine(l.id, patch)}
                          onRemove={() => update({ lines: state.lines.filter((x) => x.id !== l.id) })}
                        />
                      ))}
                    </ul>
                  )}
                </section>

                <section aria-labelledby={`${ids}-estimate`}>
                  <h2 id={`${ids}-estimate`} className="text-xl font-semibold tracking-tight">3. Your estimate</h2>
                  <div className="mt-4 grid gap-4 md:grid-cols-2">
                    {summaries.map(({ budget, lines, summary }) => (
                      <BudgetCard key={budget.id} budget={budget} summary={summary} supports={lines.length} />
                    ))}
                  </div>
                  {summaries.length > 1 && (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/40 p-4">
                      <p className="font-semibold">All budgets</p>
                      <p className="text-sm tabular-nums">
                        {formatCents(totals.costCents)} of {formatCents(totals.fundingCents)} ·{" "}
                        {totals.leftCents >= 0 ? `${formatCents(totals.leftCents)} left` : `${formatCents(-totals.leftCents)} over`}
                      </p>
                    </div>
                  )}
                  <p className="mt-3 text-xs text-muted-foreground">
                    A year is counted as 52 weeks, 26 fortnights or 12 months. Region: {regionLabel(state.region)}. Each support
                    shows the price list and day type it uses.
                  </p>
                </section>
              </TabsContent>

              {/* ── What will a budget buy? ── */}
              <TabsContent value="reverse" className="mt-6 space-y-6">
                <p className="text-sm text-muted-foreground">
                  Enter a budget and choose a support (or type a rate) to see how many hours, items or sessions it pays for.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Budget to spend" htmlFor={`${ids}-r-budget`}>
                    <MoneyInput id={`${ids}-r-budget`} value={state.reverse.budget} onChange={(v) => setReverse({ budget: v })} placeholder="e.g. 10000" />
                  </Field>
                  <Field
                    label={`Rate per ${unitLabel(reverseUnit)}`}
                    htmlFor={`${ids}-r-rate`}
                    hint={
                      reverseLimit != null
                        ? <>Price limit {formatDollars(reverseLimit)} ({regionLabel(state.region)}). Change it if your provider charges less.</>
                        : reverseItem
                          ? "This item has no price limit: enter the rate you expect to pay."
                          : "Choose a support below to use its price limit, or type a rate."
                    }
                  >
                    <MoneyInput
                      id={`${ids}-r-rate`}
                      value={state.reverse.customRate}
                      onChange={(v) => setReverse({ customRate: v })}
                      placeholder={reverseLimit != null ? reverseLimit.toFixed(2) : "Enter a rate"}
                    />
                  </Field>
                </div>

                {reverseItem ? (
                  <div className="rounded-lg border border-border bg-card p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-medium">{reverseItem.itemName}</p>
                        <p className="font-mono text-xs text-muted-foreground">{reverseItem.itemNumber}</p>
                      </div>
                      <Button variant="ghost" size="sm" onClick={() => setReverse({ itemNumber: null, customRate: "" })}>
                        <Search className="mr-1 h-4 w-4" aria-hidden="true" /> Change
                      </Button>
                    </div>
                    {families.variantsOf(reverseItem).length > 1 && (
                      <div className="mt-3 max-w-sm">
                        <Field label={splitVariant(reverseItem.itemName).kind === "day" ? "Day type or time" : "How it is delivered"} htmlFor={`${ids}-r-variant`}>
                          <select
                            id={`${ids}-r-variant`}
                            className={fieldClass}
                            value={reverseItem.itemNumber}
                            onChange={(e) => setReverse({ itemNumber: e.target.value, customRate: "" })}
                          >
                            {families.variantsOf(reverseItem).map((v) => {
                              const p = priceFor(v, state.region);
                              return (
                                <option key={v.itemNumber} value={v.itemNumber}>
                                  {splitVariant(v.itemName).variant} {p != null ? `(${formatDollars(p)})` : ""}
                                </option>
                              );
                            })}
                          </select>
                        </Field>
                      </div>
                    )}
                  </div>
                ) : (
                  <ItemPicker
                    catalogue={catalogue}
                    region={state.region}
                    label="Find a support (optional)"
                    actionLabel="Use"
                    onPick={(item) => setReverse({ itemNumber: item.itemNumber, customRate: "" })}
                  />
                )}

                <div className="grid gap-4 sm:grid-cols-3">
                  <Field
                    label={isHourly(reverseUnit) ? "Hours per session (optional)" : `${unitLabel(reverseUnit, true)} per session (optional)`}
                    htmlFor={`${ids}-r-session`}
                  >
                    <Input id={`${ids}-r-session`} inputMode="decimal" value={state.reverse.sessionLength} onChange={(e) => setReverse({ sessionLength: e.target.value })} placeholder="e.g. 1.5" className="tabular-nums" />
                  </Field>
                  <Field label="Spread over (months)" htmlFor={`${ids}-r-months`}>
                    <Input id={`${ids}-r-months`} inputMode="decimal" value={state.reverse.months} onChange={(e) => setReverse({ months: e.target.value })} className="tabular-nums" />
                  </Field>
                  <Field label="Show it per" htmlFor={`${ids}-r-freq`}>
                    <select id={`${ids}-r-freq`} className={fieldClass} value={state.reverse.frequency} onChange={(e) => setReverse({ frequency: e.target.value as Spread })}>
                      <option value="weekly">Week</option>
                      <option value="fortnightly">Fortnight</option>
                      <option value="monthly">Month</option>
                    </select>
                  </Field>
                </div>

                <ReverseResultCard
                  result={reverseResult}
                  unit={reverseUnit}
                  rate={reverseRate}
                  isLimit={reverseRate != null && reverseRate === reverseLimit}
                  per={per}
                  months={num(state.reverse.months)}
                  provenance={
                    reverseItem ? (
                      <Provenance catalogue={catalogue} item={reverseItem} region={state.region} dayType={dayTypeOf(reverseItem)} />
                    ) : (
                      <p className="text-xs text-muted-foreground">Your own rate · no price list item chosen</p>
                    )
                  }
                />
              </TabsContent>
            </Tabs>

            <section aria-labelledby={`${ids}-notes`} className="mt-10">
              <h2 id={`${ids}-notes`} className="text-xl font-semibold tracking-tight">Notes</h2>
              <label htmlFor={`${ids}-notes-text`} className="mt-1 block text-sm text-muted-foreground">
                Anything to remember or ask about. Printed with your estimate.
              </label>
              <Textarea
                id={`${ids}-notes-text`}
                className="mt-2 min-h-28"
                maxLength={4000}
                value={state.notes}
                onChange={(e) => update({ notes: e.target.value })}
              />
            </section>

            <div className="mt-8 flex flex-wrap gap-3">
              <Button onClick={() => window.print()}>
                <Printer className="mr-1 h-4 w-4" aria-hidden="true" /> Print or save as PDF
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm("Clear every budget, support and note and start again?")) setState(initialState());
                }}
              >
                <RotateCcw className="mr-1 h-4 w-4" aria-hidden="true" /> Start again
              </Button>
              <Button asChild variant="link">
                <Link to="/ndis/price-search">Search the full price list</Link>
              </Button>
            </div>

            <section className="mt-12 rounded-lg border border-primary/20 bg-primary/5 p-6">
              <h2 className="text-lg font-semibold">Want a second pair of eyes on your budget?</h2>
              <p className="mt-2 text-sm text-foreground/90">
                Our plan managers check every invoice against the price limits and can talk you through how your funding
                is tracking. There is no cost to ask.
              </p>
              <Button asChild className="mt-4"><Link to="/contact">Talk to us</Link></Button>
            </section>
          </>
        )}
      </div>

      {catalogue && byNumber && (
        <PrintView
          catalogue={catalogue}
          state={state}
          summaries={summaries}
          totals={totals}
          figures={figures}
          today={today}
          reverse={{ item: reverseItem, rate: reverseRate, isLimit: reverseRate != null && reverseRate === reverseLimit, result: reverseResult, per }}
        />
      )}
    </PublicLayout>
  );
}

// ── Results ──────────────────────────────────────────────────────────────────────────────────────────────────────

function BudgetCard({ budget, summary, supports }: { budget: Budget; summary: BudgetSummary; supports: number }) {
  const pct = summary.used == null ? (summary.costCents > 0 ? 100 : 0) : Math.round(summary.used * 100);
  return (
    <div className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">{budget.name || "Unnamed budget"}</h3>
          <p className="text-xs text-muted-foreground">
            {budget.basis === "whole" ? "Whole plan" : "What is left"} · {supports} {supports === 1 ? "support" : "supports"}
          </p>
        </div>
        <StatusBadge status={summary.status} />
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Funding</dt>
          <dd className="font-semibold tabular-nums">{formatCents(summary.fundingCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Estimated cost</dt>
          <dd className="font-semibold tabular-nums">{formatCents(summary.costCents)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{summary.leftCents >= 0 ? "Left over" : "Over by"}</dt>
          <dd className={cn("font-semibold tabular-nums", summary.leftCents < 0 && "text-destructive")}>
            {formatCents(Math.abs(summary.leftCents))}
          </dd>
        </div>
      </dl>
      <div
        className="mt-4 h-2.5 overflow-hidden rounded-full bg-secondary"
        role="meter"
        aria-label={`${budget.name || "Budget"} used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(pct, 100)}
        aria-valuetext={summary.used == null ? "No funding entered" : `${pct}% of the funding`}
      >
        <div
          className={cn("h-full rounded-full", summary.status === "over" ? "bg-destructive" : summary.status === "near" ? "bg-amber-500" : "bg-emerald-600")}
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {summary.used == null ? "Enter the funding to compare." : `${pct}% of the funding`}
      </p>
    </div>
  );
}

function ReverseResultCard({
  result,
  unit,
  rate,
  isLimit,
  per,
  months,
  provenance,
}: {
  result: ReturnType<typeof whatBudgetBuys> | null;
  unit: string | null;
  rate: number | null;
  isLimit: boolean;
  per: string;
  months: number;
  provenance: React.ReactNode;
}) {
  if (!result || rate == null) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground" aria-live="polite">
        Enter a budget and a rate (or choose a support) to see what it buys.
      </div>
    );
  }
  const hourly = isHourly(unit);
  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-6" aria-live="polite">
      <p className="text-sm text-foreground/80">This budget pays for</p>
      <p className="mt-1 text-3xl font-bold tabular-nums">
        {formatNumber(result.units)} {result.units === 1 ? unitLabel(unit) : unitLabel(unit, true)}
      </p>
      {hourly && <p className="text-sm text-muted-foreground">{hoursAndMinutes(result.units)}</p>}
      <ul className="mt-4 space-y-1 text-sm">
        <li>At {formatDollars(rate)} per {unitLabel(unit)} {isLimit ? "(the price limit)" : "(your rate)"}.</li>
        {result.sessions != null && (
          <li>
            That is <strong>{result.sessions}</strong> whole {result.sessions === 1 ? "session" : "sessions"}, costing{" "}
            {formatCents(result.spentCents)}, with {formatCents(result.leftCents)} left over.
          </li>
        )}
        {result.unitsPerPeriod != null && months > 0 && (
          <li>
            Over {formatNumber(months)} {months === 1 ? "month" : "months"}: about {formatNumber(result.unitsPerPeriod)}{" "}
            {unitLabel(unit, true)} a {per}
            {result.periodsBetweenSessions != null ? (
              <>, or one session about every {formatNumber(result.periodsBetweenSessions, 1)} {per}s</>
            ) : (
              result.sessionsPerPeriod != null && <> ({result.sessionsPerPeriod} whole {result.sessionsPerPeriod === 1 ? "session" : "sessions"} a {per})</>
            )}
            .
          </li>
        )}
      </ul>
      <div className="mt-3">{provenance}</div>
    </div>
  );
}

// ── Print ────────────────────────────────────────────────────────────────────────────────────────────────────────

function PrintView({
  catalogue,
  state,
  summaries,
  totals,
  figures,
  today,
  reverse,
}: {
  catalogue: PriceCatalogue;
  state: Saved;
  summaries: { budget: Budget; lines: Line[]; summary: BudgetSummary }[];
  totals: BudgetSummary;
  figures: Map<string, LineFigures>;
  today: string;
  reverse: { item?: CatalogueItem; rate: number | null; isLimit: boolean; result: ReturnType<typeof whatBudgetBuys> | null; per: string };
}) {
  const freq = (f: Frequency) => FREQUENCIES.find((x) => x.value === f)?.label ?? f;
  return (
    <div className="hidden px-2 text-[11pt] text-black print:block">
      <h1 className="text-2xl font-bold">NDIS plan budget estimate</h1>
      <p className="mt-1 text-sm">Prepared {today} with the Protector &amp; Care plan budget calculator (prtcas.com.au).</p>
      <div className="mt-3"><PriceListNotice catalogue={catalogue} /></div>
      <p className="mt-2 text-sm"><strong>Region:</strong> {regionLabel(state.region)}</p>

      {state.mode === "plan" ? (
        <>
          {summaries.map(({ budget, lines, summary }) => (
            <section key={budget.id} className="mt-6 break-inside-avoid">
              <h2 className="text-lg font-semibold">
                {budget.name || "Unnamed budget"} <span className="text-sm font-normal">({budget.basis === "whole" ? "whole plan" : "what is left"})</span>
              </h2>
              {lines.length > 0 && (
                <table className="mt-2 w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-black text-left">
                      <th className="py-1 pr-2">Support</th>
                      <th className="py-1 pr-2">Price list · day type</th>
                      <th className="py-1 pr-2 text-right">Rate</th>
                      <th className="py-1 pr-2">Use</th>
                      <th className="py-1 pr-2 text-right">Total units</th>
                      <th className="py-1 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const f = figures.get(l.id);
                      if (!f?.item) return null;
                      return (
                        <tr key={l.id} className="border-b border-gray-300 align-top">
                          <td className="py-1 pr-2">{f.item.itemName}<br /><span className="font-mono">{f.item.itemNumber}</span></td>
                          <td className="py-1 pr-2">{priceListOf(catalogue, f.item)?.version ?? f.item.version} · {f.dayType}</td>
                          <td className="py-1 pr-2 text-right">
                            {f.rate != null ? `${formatDollars(f.rate)}/${unitLabel(f.item.unit)}` : "—"}
                            {f.rate != null && f.rate !== f.limit && <><br />(limit {f.limit != null ? formatDollars(f.limit) : "none"})</>}
                          </td>
                          <td className="py-1 pr-2">
                            {l.quantity} {unitLabel(f.item.unit, num(l.quantity) !== 1)}, {freq(l.frequency).toLowerCase()}
                            {l.frequency !== "once" && <>, {l.months} months</>}
                          </td>
                          <td className="py-1 pr-2 text-right">{formatNumber(f.units)}</td>
                          <td className="py-1 text-right">{formatCents(f.costCents)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <p className="mt-2 text-sm">
                Funding {formatCents(summary.fundingCents)} · Estimated cost {formatCents(summary.costCents)} ·{" "}
                {summary.leftCents >= 0 ? `${formatCents(summary.leftCents)} left over` : `over by ${formatCents(-summary.leftCents)}`} ·{" "}
                <strong>{STATUS[summary.status].label}</strong>
              </p>
            </section>
          ))}
          {summaries.length > 1 && (
            <p className="mt-4 border-t border-black pt-2 text-sm font-semibold">
              All budgets: {formatCents(totals.costCents)} of {formatCents(totals.fundingCents)} ·{" "}
              {totals.leftCents >= 0 ? `${formatCents(totals.leftCents)} left over` : `over by ${formatCents(-totals.leftCents)}`}
            </p>
          )}
          <p className="mt-2 text-xs">A year is counted as 52 weeks, 26 fortnights or 12 months.</p>
        </>
      ) : (
        <section className="mt-6">
          <h2 className="text-lg font-semibold">What a budget buys</h2>
          {reverse.result && reverse.rate != null ? (
            <ul className="mt-2 space-y-1 text-sm">
              <li>Budget: {formatDollars(num(state.reverse.budget))}</li>
              <li>
                Support: {reverse.item ? `${reverse.item.itemName} (${reverse.item.itemNumber}), price list ${reverse.item.version}, ${dayTypeOf(reverse.item)}` : "own rate, no price list item"}
              </li>
              <li>Rate: {formatDollars(reverse.rate)} per {unitLabel(reverse.item?.unit ?? "H")} {reverse.isLimit ? "(price limit)" : "(your rate)"}</li>
              <li><strong>Pays for {formatNumber(reverse.result.units)} {unitLabel(reverse.item?.unit ?? "H", true)}</strong></li>
              {reverse.result.sessions != null && <li>{reverse.result.sessions} whole sessions, {formatCents(reverse.result.leftCents)} left over</li>}
              {reverse.result.unitsPerPeriod != null && <li>About {formatNumber(reverse.result.unitsPerPeriod)} a {reverse.per} over {state.reverse.months} months</li>}
            </ul>
          ) : (
            <p className="mt-2 text-sm">No budget or rate entered.</p>
          )}
        </section>
      )}

      {state.notes.trim() && (
        <section className="mt-6 break-inside-avoid">
          <h2 className="text-lg font-semibold">Notes</h2>
          <p className="mt-1 whitespace-pre-wrap text-sm">{state.notes}</p>
        </section>
      )}

      <p className="mt-6 border-t border-gray-400 pt-2 text-xs">
        This is an estimate, not a quote. It uses the NDIS price limits shown above for the region and day types listed.
        Providers may charge less than the limit, your plan may set its own rules for some supports, and actual costs
        depend on when and how supports are delivered.
      </p>
    </div>
  );
}
