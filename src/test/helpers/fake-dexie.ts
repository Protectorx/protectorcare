/**
 * In-memory stand-in for the slice of Dexie that src/lib/offline uses, for vitest (jsdom has no IndexedDB and
 * fake-indexeddb is not installed). Use it with `vi.mock("dexie", ...)` so the real src/lib/offline/db.ts
 * schema is what the tests run against.
 *
 * It keeps the IndexedDB rules the offline code depends on:
 * - where(field) works only on the primary key or a declared index (Dexie throws otherwise);
 * - an index lists only rows whose value there is a valid IndexedDB key (number, string, Date, array).
 *   Booleans, null and undefined are not keys, so where("synced").equals(0) does not find `synced: false`;
 * - a compound index "[a+b]" keys a row by [row.a, row.b], and lists it only if every part is a valid key;
 * - index lookups come back in key order, then primary-key order.
 * Each FakeDexie instance (one per module load) has its own tables; upgrade callbacks are recorded per version.
 */

type Row = Record<string, unknown>;
type Key = string | number | Date | Key[];

/**
 * Interleaving hooks for race tests (task #12 H2): `onRead(table)` runs as a read of `table` starts (get, toArray,
 * count, first, sortBy), `onTransaction(mode)` as a transaction's body is about to run. A test switches the
 * signed-in user there to land between a caller's check and the read or write it guards. Reset them to null.
 */
export const fakeHooks = {
  onRead: null as ((table: string) => void) | null,
  onTransaction: null as ((mode: string) => void) | null,
};

function isValidKey(v: unknown): v is Key {
  if (typeof v === "number") return !Number.isNaN(v);
  if (typeof v === "string") return true;
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  if (Array.isArray(v)) return v.every(isValidKey);
  return false;
}

function keyRank(k: Key): number {
  if (typeof k === "number") return 0;
  if (k instanceof Date) return 1;
  if (typeof k === "string") return 2;
  return 3;
}

export function compareKeys(a: Key, b: Key): number {
  const ra = keyRank(a);
  const rb = keyRank(b);
  if (ra !== rb) return ra - rb;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compareKeys(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  const va = a instanceof Date ? a.getTime() : (a as string | number);
  const vb = b instanceof Date ? b.getTime() : (b as string | number);
  return va < vb ? -1 : va > vb ? 1 : 0;
}

function clone<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clone) as unknown as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Row = {};
    for (const [k, x] of Object.entries(v as Row)) out[k] = clone(x);
    return out as T;
  }
  return v; // Dates, Blobs, primitives: by value / reference
}

function applyChanges(row: Row, changes: Row) {
  for (const [k, v] of Object.entries(changes)) {
    if (v === undefined) delete row[k];
    else row[k] = clone(v);
  }
}

class FakeCollection<T> {
  constructor(
    private readonly table: FakeTable<T>,
    private readonly source: () => Array<{ key: Key; row: Row }>,
    private readonly filters: Array<(r: T) => boolean> = [],
    private readonly max = Infinity,
  ) {}

  private entries() {
    return this.source().filter(({ row }) => this.filters.every((f) => f(clone(row) as T))).slice(0, this.max);
  }

  and(fn: (r: T) => boolean) { return new FakeCollection(this.table, this.source, [...this.filters, fn], this.max); }
  filter(fn: (r: T) => boolean) { return this.and(fn); }
  limit(n: number) { return new FakeCollection(this.table, this.source, this.filters, Math.min(this.max, n)); }
  async toArray(): Promise<T[]> { fakeHooks.onRead?.(this.table.name); return this.entries().map(({ row }) => clone(row) as T); }
  async count(): Promise<number> { fakeHooks.onRead?.(this.table.name); return this.entries().length; }
  async first(): Promise<T | undefined> { fakeHooks.onRead?.(this.table.name); const e = this.entries()[0]; return e ? (clone(e.row) as T) : undefined; }
  async sortBy(field: string): Promise<T[]> {
    const rows = await this.toArray();
    return rows.sort((a, b) => {
      const va = (a as Row)[field];
      const vb = (b as Row)[field];
      if (!isValidKey(va) || !isValidKey(vb)) return 0;
      return compareKeys(va, vb);
    });
  }
  async modify(changes: Row | ((r: T) => void)): Promise<number> {
    const hits = this.entries();
    for (const { key } of hits) {
      const row = this.table.raw(key)!;
      if (typeof changes === "function") {
        const copy = clone(row) as T;
        changes(copy);
        this.table.replace(key, copy as unknown as Row);
      } else {
        applyChanges(row, changes);
      }
    }
    return hits.length;
  }
  async delete(): Promise<number> {
    const hits = this.entries();
    for (const { key } of hits) this.table.remove(key);
    return hits.length;
  }
}

class FakeWhere<T> {
  constructor(private readonly table: FakeTable<T>, private readonly field: string) {}
  private indexed(pred: (k: Key) => boolean) {
    return () => this.table.indexEntries(this.field).filter(({ ik }) => pred(ik)).map(({ key, row }) => ({ key, row }));
  }
  private static check(v: unknown): Key {
    if (!isValidKey(v)) throw new Error(`DataError: ${String(v)} is not a valid key`);
    return v;
  }
  equals(v: unknown) { const k = FakeWhere.check(v); return new FakeCollection(this.table, this.indexed((ik) => compareKeys(ik, k) === 0)); }
  notEqual(v: unknown) { const k = FakeWhere.check(v); return new FakeCollection(this.table, this.indexed((ik) => compareKeys(ik, k) !== 0)); }
  anyOf(vs: unknown[]) {
    const ks = vs.map(FakeWhere.check);
    return new FakeCollection(this.table, this.indexed((ik) => ks.some((k) => compareKeys(ik, k) === 0)));
  }
}

export class FakeTable<T = Row, TKey = Key> {
  private rows = new Map<string, { key: Key; row: Row }>();
  private nextId = 1;
  readonly primKey: string;
  readonly autoIncrement: boolean;
  indexes: string[];

  constructor(readonly name: string, spec: string) {
    const parts = spec.split(",").map((p) => p.trim()).filter(Boolean);
    this.autoIncrement = parts[0].startsWith("++");
    this.primKey = parts[0].replace(/^\+\+/, "");
    this.indexes = parts.slice(1);
  }

  setSpec(spec: string) {
    const parts = spec.split(",").map((p) => p.trim()).filter(Boolean);
    this.indexes = parts.slice(1);
  }

  private static id(key: Key) { return JSON.stringify(key instanceof Date ? { d: key.getTime() } : key); }

  raw(key: Key) { return this.rows.get(FakeTable.id(key))?.row; }
  replace(key: Key, row: Row) { this.rows.set(FakeTable.id(key), { key, row: clone(row) }); }
  remove(key: Key) { this.rows.delete(FakeTable.id(key)); }

  private byPrimaryKey() {
    return [...this.rows.values()].sort((a, b) => compareKeys(a.key, b.key));
  }

  indexEntries(field: string) {
    if (field !== this.primKey && !this.indexes.includes(field)) {
      throw new Error(`SchemaError: KeyPath ${field} on object store ${this.name} is not indexed`);
    }
    const compound = /^\[(.+)\]$/.exec(field)?.[1].split("+");
    const valueAt = (row: Row) => (compound ? compound.map((f) => row[f]) : row[field]);
    return this.byPrimaryKey()
      .map(({ key, row }) => ({ key, row, ik: field === this.primKey ? key : valueAt(row) }))
      .filter((e): e is { key: Key; row: Row; ik: Key } => isValidKey(e.ik))
      .sort((a, b) => compareKeys(a.ik, b.ik) || compareKeys(a.key, b.key));
  }

  private keyOf(obj: Row): Key {
    let k = obj[this.primKey];
    if (k === undefined && this.autoIncrement) {
      k = this.nextId++;
      obj[this.primKey] = k;
    }
    if (!isValidKey(k)) throw new Error(`DataError: no valid primary key for ${this.name}`);
    if (typeof k === "number" && k >= this.nextId) this.nextId = k + 1;
    return k;
  }

  async add(obj: T): Promise<TKey> {
    const row = clone(obj) as unknown as Row;
    const key = this.keyOf(row);
    if (this.rows.has(FakeTable.id(key))) throw new Error(`ConstraintError: key already exists in ${this.name}`);
    this.rows.set(FakeTable.id(key), { key, row });
    return key as unknown as TKey;
  }
  async put(obj: T): Promise<TKey> {
    const row = clone(obj) as unknown as Row;
    const key = this.keyOf(row);
    this.rows.set(FakeTable.id(key), { key, row });
    return key as unknown as TKey;
  }
  async bulkPut(objs: T[]) { for (const o of objs) await this.put(o); }
  async bulkAdd(objs: T[]) { for (const o of objs) await this.add(o); }
  async get(key: TKey): Promise<T | undefined> {
    fakeHooks.onRead?.(this.name);
    const row = this.raw(key as unknown as Key);
    return row ? (clone(row) as T) : undefined;
  }
  async update(key: TKey, changes: Partial<T>): Promise<number> {
    const row = this.raw(key as unknown as Key);
    if (!row) return 0;
    applyChanges(row, changes as Row);
    return 1;
  }
  async delete(key: TKey) { this.remove(key as unknown as Key); }
  async clear() { this.rows.clear(); }
  async toArray(): Promise<T[]> { fakeHooks.onRead?.(this.name); return this.byPrimaryKey().map(({ row }) => clone(row) as T); }
  async count(): Promise<number> { fakeHooks.onRead?.(this.name); return this.rows.size; }
  where(field: string) { this.indexEntries(field); return new FakeWhere<T>(this, field); }
  toCollection() { return new FakeCollection<T>(this, () => this.byPrimaryKey()); }
  filter(fn: (r: T) => boolean) { return this.toCollection().filter(fn); }
}

export type UpgradeFn = (tx: { table: (name: string) => FakeTable }) => unknown;

export default class FakeDexie {
  readonly upgrades = new Map<number, UpgradeFn>();
  readonly fakeTables = new Map<string, FakeTable>();
  verno = 0;

  constructor(readonly name: string) {}

  version(n: number) {
    this.verno = Math.max(this.verno, n);
    return {
      stores: (schema: Record<string, string>) => {
        for (const [tableName, spec] of Object.entries(schema)) {
          const existing = this.fakeTables.get(tableName);
          if (existing) existing.setSpec(spec);
          else this.fakeTables.set(tableName, new FakeTable(tableName, spec));
          (this as unknown as Record<string, FakeTable>)[tableName] = this.fakeTables.get(tableName)!;
        }
        const chain = {
          upgrade: (fn: UpgradeFn) => { this.upgrades.set(n, fn); return chain; },
        };
        return chain;
      },
    };
  }

  table(name: string): FakeTable {
    const t = this.fakeTables.get(name);
    if (!t) throw new Error(`InvalidTableError: table ${name} does not exist`);
    return t;
  }

  /** Run the upgrade registered for `version` against the current rows, as Dexie does on open. */
  async runUpgrade(version: number) {
    const fn = this.upgrades.get(version);
    if (!fn) throw new Error(`no upgrade registered for version ${version}`);
    await fn({ table: (name: string) => this.table(name) });
  }

  /** The read-write transactions, one after another: IndexedDB runs overlapping read-write transactions in turn, so
   *  one never sees another's half-done work (the app never nests them). Read-only ones run at once. */
  private rwQueue: Promise<unknown> = Promise.resolve();

  async transaction(mode: string, ...args: unknown[]) {
    const fn = args[args.length - 1] as () => unknown;
    if (mode !== "rw" && mode !== "readwrite") {
      fakeHooks.onTransaction?.(mode);
      return fn();
    }
    const run = this.rwQueue.then(() => {
      fakeHooks.onTransaction?.(mode);
      return fn();
    });
    this.rwQueue = run.catch(() => undefined);
    return run;
  }

  /** Drop every row (a fresh device). */
  async resetAll() {
    for (const t of this.fakeTables.values()) await t.clear();
  }
}

export { FakeDexie as Dexie };
