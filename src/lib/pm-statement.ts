// Plan Manager → Statements (Desktop design): period choices and the plain-language summary blocks
// ("What was spent", "Where your plan stands", "Invoices handled for you"). Every figure comes from
// get_participant_plan_statement; this only words it.

export interface StatementData {
  participant: { id: string; name: string | null; ndis_number: string | null; plan_management_type: string | null };
  period: { from: string; to: string };
  generated_at: string;
  totals: { allocated: number; spent: number; committed: number; remaining: number; invoiced_in_period: number; paid_in_period: number };
  categories: Array<{ category_name: string | null; category_code: string | null; allocated: number; spent: number; committed: number; remaining: number; effective_from: string | null; effective_until: string | null }>;
  providers: Array<{ provider_name: string; invoice_count: number; total: number; paid: number | null }>;
  transactions: Array<{ invoice_id: string; invoice_number: string | null; date: string; provider_name: string; budget_category: string | null; amount: number; status: string; paid_at: string | null }>;
  uncategorised_invoice_count: number;
}

export interface PeriodOption { key: string; label: string; from: string | null; to: string }

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** This quarter, last quarter, and the whole plan to date (from = plan start, resolved by the caller). */
export function periodOptions(now: Date = new Date()): PeriodOption[] {
  const q = Math.floor(now.getMonth() / 3) * 3;
  const cur = new Date(now.getFullYear(), q, 1);
  const prev = new Date(now.getFullYear(), q - 3, 1);
  const label = (d: Date) => `${MON[d.getMonth()]} – ${MON[d.getMonth() + 2]} ${d.getFullYear()}`;
  const end = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 3, 0);
  return [
    { key: "this", label: label(cur), from: iso(cur), to: iso(now) },
    { key: "last", label: label(prev), from: iso(prev), to: iso(end(prev)) },
    { key: "plan", label: "Full plan to date", from: null, to: iso(now) },
  ];
}

/** Earliest start of the participant's live funding categories — the plan start as the platform knows it. */
export function planStart(data: StatementData | null | undefined): string | null {
  const starts = (data?.categories ?? []).map((c) => c.effective_from).filter((d): d is string => !!d).sort();
  return starts[0] ?? null;
}

const aud = (n: number) => Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" });
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function statementBlocks(d: StatementData, today: Date = new Date()): Array<{ h: string; body: string }> {
  // 1. What was spent — by budget category, in the period.
  const byCat = new Map<string, { n: number; total: number }>();
  for (const t of d.transactions) {
    const k = t.budget_category ?? "Not yet charged to a category";
    const e = byCat.get(k) ?? { n: 0, total: 0 };
    e.n += 1; e.total += Number(t.amount);
    byCat.set(k, e);
  }
  const spent = d.transactions.length === 0
    ? "Nothing was invoiced in this period."
    : [...byCat.entries()].sort((a, b) => b[1].total - a[1].total)
        .map(([k, v]) => `${k}: ${plural(v.n, "invoice")}, ${aud(v.total)}.`).join(" ")
      + ` Total this period: ${aud(d.totals.invoiced_in_period)}.`;

  // 2. Where the plan stands — current balances against time elapsed.
  const start = planStart(d);
  const ends = d.categories.map((c) => c.effective_until).filter((x): x is string => !!x).sort();
  const endIso = ends[ends.length - 1];
  let elapsed: number | null = null;
  if (start && endIso) {
    const s = Date.parse(`${start}T00:00:00`), e = Date.parse(`${endIso}T00:00:00`);
    if (e > s) elapsed = Math.min(100, Math.max(0, Math.round(((today.getTime() - s) / (e - s)) * 100)));
  }
  const busiest = [...d.categories].filter((c) => Number(c.allocated) > 0)
    .sort((a, b) => Number(b.spent) / Number(b.allocated) - Number(a.spent) / Number(a.allocated))[0];
  const stands = d.categories.length === 0
    ? "No plan budgets are loaded for this participant yet."
    : `Your plan budget is ${pct(Number(d.totals.spent), Number(d.totals.allocated))}% used`
      + (elapsed != null ? ` with ${elapsed}% of the plan year passed` : "")
      + `. ${aud(Number(d.totals.remaining))} remains.`
      + (busiest ? ` ${busiest.category_name ?? "One category"} is the most used at ${pct(Number(busiest.spent), Number(busiest.allocated))}%.` : "");

  // 3. Invoices handled — counts only; the itemised list follows the summary.
  const paid = d.transactions.filter((t) => t.paid_at || t.status === "paid").length;
  const handled = d.transactions.length === 0
    ? "No invoices were received for you in this period."
    : `${plural(d.transactions.length, "invoice")} received for you in this period and checked before payment. `
      + `${paid} paid to ${paid === 1 ? "the provider" : "providers"}${d.transactions.length - paid > 0 ? `, ${d.transactions.length - paid} still being processed` : ""}.`
      + (d.uncategorised_invoice_count > 0 ? ` ${plural(d.uncategorised_invoice_count, "invoice")} not yet charged to a budget category.` : "");

  return [
    { h: "What was spent", body: spent },
    { h: "Where your plan stands", body: stands },
    { h: "Invoices handled for you", body: handled },
  ];
}
