// An in-memory stand-in for the supabase-js query builder that APPLIES each query's filters, for tests that must feed
// a browser engine exactly the rows a database would give it (the pay run parity suite, SEC7 part c). The other fakes
// in this folder return canned rows whatever the query says; this one answers from tables:
//   - select: columns, `*`, and one-level embeds (`employees(...)`, `alias:fk(...)`, `table!inner(...)`);
//   - filters: eq, neq, gt, gte, lt, lte, in, is, not(col, 'is', value), also on an embed's columns (`payroll_runs.x`);
//   - order (several, stable, nulls last), range, limit, single, maybeSingle; update with the same filters;
//   - rpc, through a handler the test gives.
// Values compare as PostgreSQL would for the types the pay run reads: instants (text with a 'T') by time, dates and
// other text as text, numbers as numbers.

export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;
type Filter = { col: string; op: string; val: unknown };

/** The foreign key an unaliased embed follows from the parent row (`employees(...)` from an attendance row). */
const EMBED_FK: Record<string, string> = { employees: "employee_id", payroll_runs: "payroll_run_id", client_shifts: "shift_id" };

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

type Embed = { key: string; table: string; fk: string; inner: boolean; cols: string[] };
function parseSelect(sel: string): { cols: string[]; star: boolean; embeds: Embed[] } {
  const cols: string[] = [];
  const embeds: Embed[] = [];
  let star = false;
  for (const item of splitTop(sel)) {
    const m = item.match(/^(?:(\w+):)?(\w+)(!inner)?\((.*)\)$/s);
    if (m) {
      const [, alias, name, inner, inside] = m;
      // `client_shifts:shift_id(...)`: the alias names the result key, the name after it the foreign key column.
      const table = alias ?? name;
      const fk = alias ? name : (EMBED_FK[name] ?? `${name}_id`);
      embeds.push({ key: table, table, fk, inner: !!inner, cols: splitTop(inside) });
    } else if (item === "*") star = true;
    else cols.push(item);
  }
  return { cols, star, embeds };
}

const isInstant = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v);
function cmp(a: unknown, b: unknown): number {
  if (isInstant(a) && isInstant(b)) return Date.parse(a as string) - Date.parse(b as string);
  if (typeof a === "number" || typeof b === "number") return Number(a) - Number(b);
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
const same = (a: unknown, b: unknown) => (a == null || b == null ? false : cmp(a, b) === 0);

function getPath(row: Row, col: string): unknown {
  if (!col.includes(".")) return row[col];
  const [head, tail] = col.split(".", 2);
  const sub = row[head] as Row | null | undefined;
  return sub == null ? undefined : sub[tail];
}

function passes(row: Row, f: Filter): boolean {
  const v = getPath(row, f.col);
  switch (f.op) {
    case "eq": return same(v, f.val);
    case "neq": return v != null && !same(v, f.val);
    case "gt": return v != null && cmp(v, f.val) > 0;
    case "gte": return v != null && cmp(v, f.val) >= 0;
    case "lt": return v != null && cmp(v, f.val) < 0;
    case "lte": return v != null && cmp(v, f.val) <= 0;
    case "in": return v != null && (f.val as unknown[]).some((x) => same(v, x));
    case "is": return f.val === null ? v == null : v === f.val;
    case "not.is": return f.val === null ? v != null : v !== f.val;
    default: throw new Error(`fake-postgrest: unsupported filter ${f.op}`);
  }
}

function pick(row: Row, cols: string[], star: boolean): Row {
  if (star) return { ...row };
  const out: Row = {};
  for (const c of cols) out[c] = row[c] ?? null;
  return out;
}

export function makeFakeClient(db: { tables: Tables; rpc?: (fn: string, args: Record<string, unknown>) => unknown }) {
  const builder = (table: string) => {
    let sel = "*";
    let head = false, countExact = false;
    let update: Row | null = null;
    const filters: Filter[] = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let single: "one" | "maybe" | null = null;

    const run = () => {
      const rows = db.tables[table] ?? [];
      if (update) {
        let n = 0;
        for (const r of rows) if (filters.every((f) => passes(r, f))) { Object.assign(r, update); n++; }
        return { data: null, error: null, count: n };
      }
      const { cols, star, embeds } = parseSelect(sel);
      let found: Array<{ r: Row; src: Row }> = [];
      for (const r of rows) {
        const base = pick(r, cols, star);
        let keep = true;
        for (const e of embeds) {
          const target = (db.tables[e.table] ?? []).find((t) => same(t.id, r[e.fk]));
          base[e.key] = target ? pick(target, e.cols, e.cols.includes("*")) : null;
          // filters on the embed's own columns (`payroll_runs.status`) filter the embed; `!inner` then drops the row
          const own = filters.filter((f) => f.col.startsWith(`${e.key}.`));
          if (target && own.some((f) => !passes({ [e.key]: target } as Row, f))) base[e.key] = null;
          if (e.inner && base[e.key] == null) keep = false;
        }
        // filters on the row's own columns read the stored row (a column need not be selected to filter on it)
        if (keep && filters.filter((f) => !f.col.includes(".")).every((f) => passes(r, f))) found.push({ r: base, src: r });
      }
      if (orders.length) {
        const sorted = found.map((x, i) => ({ ...x, i }));
        sorted.sort((a, b) => {
          for (const o of orders) {
            const x = a.src[o.col], y = b.src[o.col];
            if (x == null && y == null) continue;
            if (x == null) return 1;
            if (y == null) return -1;
            const c = cmp(x, y);
            if (c !== 0) return o.asc ? c : -c;
          }
          return a.i - b.i;
        });
        found = sorted;
      }
      let out = found.map((x) => x.r);
      if (range) out = out.slice(range[0], range[1] + 1);
      if (limit != null) out = out.slice(0, limit);
      if (head) return { data: null, error: null, count: out.length };
      if (single) {
        if (out.length > 1) return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
        if (out.length === 0 && single === "one") return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
        return { data: out[0] ?? null, error: null };
      }
      return { data: out, error: null, ...(countExact ? { count: out.length } : {}) };
    };

    const q: Record<string, unknown> = {
      select(s?: string, opts?: { count?: string; head?: boolean }) { if (s) sel = s; head = !!opts?.head; countExact = opts?.count === "exact"; return q; },
      update(v: Row) { update = v; return q; },
      eq(c: string, v: unknown) { filters.push({ col: c, op: "eq", val: v }); return q; },
      neq(c: string, v: unknown) { filters.push({ col: c, op: "neq", val: v }); return q; },
      gt(c: string, v: unknown) { filters.push({ col: c, op: "gt", val: v }); return q; },
      gte(c: string, v: unknown) { filters.push({ col: c, op: "gte", val: v }); return q; },
      lt(c: string, v: unknown) { filters.push({ col: c, op: "lt", val: v }); return q; },
      lte(c: string, v: unknown) { filters.push({ col: c, op: "lte", val: v }); return q; },
      in(c: string, v: unknown[]) { filters.push({ col: c, op: "in", val: v }); return q; },
      is(c: string, v: unknown) { filters.push({ col: c, op: "is", val: v }); return q; },
      not(c: string, op: string, v: unknown) {
        if (op !== "is") throw new Error(`fake-postgrest: unsupported not(${op})`);
        filters.push({ col: c, op: "not.is", val: v }); return q;
      },
      order(c: string, opts?: { ascending?: boolean }) { orders.push({ col: c, asc: opts?.ascending !== false }); return q; },
      range(a: number, b: number) { range = [a, b]; return q; },
      limit(n: number) { limit = n; return q; },
      single() { single = "one"; return q; },
      maybeSingle() { single = "maybe"; return q; },
      then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) { return Promise.resolve().then(run).then(res, rej); },
    };
    return q;
  };
  return {
    from: (t: string) => builder(t),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (!db.rpc) return { data: null, error: { message: `fake-postgrest: no rpc ${fn}` } };
      return { data: db.rpc(fn, args ?? {}), error: null };
    },
  };
}
