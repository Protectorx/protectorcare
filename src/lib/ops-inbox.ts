// Ops inbox — ranking, grouping and metrics (OPS-INBOX-SPEC §3, §5).
//
// Ranking is CANON, not preference: statutory clocks pin to the top ordered by
// time remaining; then money items by |net impact|; then operational by age.
// There is no manual sorting — the queue's order IS the product's judgement
// about what matters, and it must be the same for every admin.

export type OpsSeverity = "statutory" | "money" | "operational";

export interface OpsExceptionRow {
  id: string;
  type: string;
  severity: OpsSeverity;
  cause: string;
  source_table: string;
  source_id: string;
  rule_id: string | null;
  rule_version: number | null;
  entities: Array<{ kind: string; id: string; label?: string }>;
  impact: { cost?: number; revenue?: number; net?: number };
  deadline: string | null;
  group_key: string | null;
  actions: Array<{ key: string; label: string; suggested?: boolean }>;
  status: string;
  created_at: string;
  resolved_at?: string | null;
}

/** A queue entry: a single exception, or a same-cause group rendered as ONE
 *  card with one fix. */
export interface QueueCard {
  key: string;
  severity: OpsSeverity;
  items: OpsExceptionRow[];
  /** Group cards aggregate net; single cards carry their own. */
  net: number;
  deadline: string | null;
  createdAt: string;
  isGroup: boolean;
}

const sevRank: Record<OpsSeverity, number> = { statutory: 0, money: 1, operational: 2 };

const netOf = (e: OpsExceptionRow): number => Number(e.impact?.net ?? 0);

/** Collapse same-cause exceptions into cards. Statutory items NEVER group —
 *  each is its own card (they resolve one-by-one; the hard floor). */
export function buildQueue(rows: OpsExceptionRow[]): QueueCard[] {
  const open = rows.filter((r) => r.status === "open");
  const groups = new Map<string, OpsExceptionRow[]>();
  const singles: OpsExceptionRow[] = [];
  for (const r of open) {
    if (r.group_key && r.severity !== "statutory") {
      groups.set(r.group_key, [...(groups.get(r.group_key) ?? []), r]);
    } else {
      singles.push(r);
    }
  }
  const cards: QueueCard[] = [];
  for (const [key, items] of groups) {
    cards.push({
      key,
      severity: items[0].severity,
      items,
      net: Math.round(items.reduce((a, i) => a + netOf(i), 0) * 100) / 100,
      deadline: items.map((i) => i.deadline).filter(Boolean).sort()[0] ?? null,
      createdAt: items.map((i) => i.created_at).sort()[0],
      isGroup: items.length > 1,
    });
  }
  for (const r of singles) {
    cards.push({
      key: r.id, severity: r.severity, items: [r], net: netOf(r),
      deadline: r.deadline, createdAt: r.created_at, isGroup: false,
    });
  }
  return rankCards(cards);
}

export function rankCards(cards: QueueCard[]): QueueCard[] {
  return [...cards].sort((a, b) => {
    if (sevRank[a.severity] !== sevRank[b.severity]) return sevRank[a.severity] - sevRank[b.severity];
    if (a.severity === "statutory") {
      // Least time remaining first; no deadline sinks below dated ones.
      if (a.deadline && b.deadline) return a.deadline.localeCompare(b.deadline);
      if (a.deadline) return -1;
      if (b.deadline) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    }
    if (a.severity === "money") {
      const d = Math.abs(b.net) - Math.abs(a.net);
      if (d !== 0) return d;
      return a.createdAt.localeCompare(b.createdAt);
    }
    // operational: oldest first (SLA age).
    return a.createdAt.localeCompare(b.createdAt);
  });
}

// ---------------------------------------------------------------------------
// Metrics (§5 — the honesty panel)
// ---------------------------------------------------------------------------
export interface OpsMetrics {
  openCount: number;
  statutoryCount: number;
  dollarsAtRisk: number;       // sum of |net| across open exceptions
  medianClearHours: number | null;
}

export function computeMetrics(rows: OpsExceptionRow[]): OpsMetrics {
  const open = rows.filter((r) => r.status === "open");
  const cleared = rows
    .filter((r) => (r.status === "resolved" || r.status === "dismissed") && r.resolved_at)
    .map((r) => (Date.parse(r.resolved_at!) - Date.parse(r.created_at)) / 3_600_000)
    .filter((h) => h >= 0)
    .sort((a, b) => a - b);
  const median = cleared.length === 0 ? null
    : cleared.length % 2 === 1 ? cleared[(cleared.length - 1) / 2]
    : (cleared[cleared.length / 2 - 1] + cleared[cleared.length / 2]) / 2;
  return {
    openCount: open.length,
    statutoryCount: open.filter((r) => r.severity === "statutory").length,
    dollarsAtRisk: Math.round(open.reduce((a, r) => a + Math.abs(netOf(r)), 0) * 100) / 100,
    medianClearHours: median === null ? null : Math.round(median * 10) / 10,
  };
}

// ---------------------------------------------------------------------------
// Tolerance preview (§2) — what WOULD each tolerance have auto-approved,
// against real recent weeks. Evidence-based tuning, not vibes.
// ---------------------------------------------------------------------------
export interface TimesheetSample {
  submittedHours: number;
  rosteredHours: number;
}

export function stpRateAtTolerance(samples: TimesheetSample[], toleranceMinutes: number): number | null {
  const usable = samples.filter((s) => s.rosteredHours > 0);
  if (usable.length === 0) return null;
  const tol = toleranceMinutes / 60;
  const passing = usable.filter(
    (s) => Math.abs(s.submittedHours - s.rosteredHours) <= Math.max(tol, s.rosteredHours * 0.02),
  ).length;
  return Math.round((passing / usable.length) * 1000) / 10;
}
