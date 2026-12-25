/**
 * A supabase client stand-in for the offline-queue tests: one switchable session and a log of every request
 * that left the "device". Use with
 * `vi.mock("@/integrations/supabase/client", async () => ({ supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase }))`.
 *
 * As with supabase-js, a request is sent as the session stored when it goes out, unless it names its own
 * `Authorization` header (postgrest `.setHeader`, storage `upload(..., { headers })`): then it is sent as the
 * user whose token that header carries. `as` in the log is that identity, the auth.uid() the server would see.
 *
 * audit_logs inserts are checked the way the database checks a client audit row after task #12 G4
 * (user_id = auth.uid()): a row naming anyone else is refused with 42501, so a test can see a writer comply.
 *
 * Reads (task #12 H2): `serveRows(table, as => rows)` sets what a select on that table returns to each identity
 * (as RLS would), after its eq / in filters; every select is logged too (kind "select").
 */

type Row = Record<string, unknown>;
type AuthCallback = (event: string, session: { user: { id: string } } | null) => void;
type Then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise<unknown>;

export interface SentRequest {
  as: string | null;
  kind: "insert" | "update" | "upload" | "select" | "rpc";
  table: string;
  rows: Row[];
  match?: Row;
  path?: string;
  /** True when the request named its own Authorization header. */
  pinned: boolean;
}

const state = {
  uid: null as string | null,
  sent: [] as SentRequest[],
  refuse: new Map<string, { code: string; message: string }>(),
  refuseRow: new Map<string, (row: Row) => boolean>(),
  afterSend: null as ((req: SentRequest) => void) | null,
  afterGetSession: null as ((call: number) => void) | null,
  getSessionCalls: 0,
  listeners: [] as AuthCallback[],
  seq: 0,
  /** Per user, the generation of their current access token (an older one has expired). */
  tokenGen: new Map<string, number>(),
  served: new Map<string, (as: string | null) => Row[]>(),
  signOutError: null as { message: string } | null,
  rpcResult: new Map<string, unknown>(),
};

const tokenOf = (uid: string) => `token-${uid}#${state.tokenGen.get(uid) ?? 1}`;
const session = () =>
  state.uid
    ? { user: { id: state.uid }, access_token: tokenOf(state.uid), refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600 }
    : null;

/** The user an Authorization header value authenticates as (null for anything that is not a fake token). */
function parseHeader(value: string | undefined): { uid: string; gen: number } | null {
  const m = /^Bearer token-([^#]+)#(\d+)$/.exec(value ?? "");
  return m ? { uid: m[1], gen: Number(m[2]) } : null;
}

/** The identity a request goes out as: its own header's, or else the session stored now. */
const identity = (auth: string | undefined) => (auth !== undefined ? parseHeader(auth)?.uid ?? null : state.uid);

/** A request naming a token that has since expired is refused before anything else, as PostgREST does. */
function expired(auth: string | undefined) {
  const t = parseHeader(auth);
  return t && t.gen < (state.tokenGen.get(t.uid) ?? 1) ? { code: "PGRST301", message: "JWT expired" } : null;
}

function record(req: SentRequest) {
  state.sent.push(req);
  state.afterSend?.(req);
}

function refusal(table: string, rows: Row[], as: string | null) {
  if (table === "audit_logs" && rows.some((r) => as === null || r.user_id !== as)) {
    return { code: "42501", message: 'new row violates row-level security policy for table "audit_logs"' };
  }
  const bad = state.refuseRow.get(table);
  if (bad && rows.some(bad)) return { code: "42501", message: `new row violates row-level security policy for table "${table}"` };
  return state.refuse.get(table) ?? null;
}

function insertBuilder(table: string, input: Row | Row[]) {
  const rows = (Array.isArray(input) ? input : [input]).map((r) => ({ ...r }));
  let auth: string | undefined;
  const run = () => {
    const as = identity(auth);
    const error = expired(auth) ?? refusal(table, rows, as);
    record({ as, kind: "insert", table, rows, pinned: auth !== undefined });
    if (error) return { data: null, error };
    const out = rows.map((r) => ({ id: `srv-${++state.seq}`, ...r }));
    return { data: out, error: null };
  };
  const single = () => {
    const res = run();
    return Promise.resolve(res.error ? res : { data: res.data![0], error: null });
  };
  const then: Then = (ok, bad) => Promise.resolve(run()).then(ok, bad);
  const builder = {
    setHeader: (name: string, value: string) => {
      if (name.toLowerCase() === "authorization") auth = value;
      return builder;
    },
    select: () => ({ single, then }),
    then,
  };
  return builder;
}

function updateBuilder(table: string, values: Row) {
  let auth: string | undefined;
  const builder = {
    setHeader: (name: string, value: string) => {
      if (name.toLowerCase() === "authorization") auth = value;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      const run = () => {
        const error = expired(auth) ?? state.refuse.get(table) ?? null;
        record({ as: identity(auth), kind: "update", table, rows: [{ ...values }], match: { [col]: val }, pinned: auth !== undefined });
        return { data: null, error };
      };
      const then: Then = (ok, bad) => Promise.resolve(run()).then(ok, bad);
      return { then };
    },
  };
  return builder;
}

function selectBuilder(table: string) {
  let auth: string | undefined;
  const filters: Array<(r: Row) => boolean> = [];
  let max = Infinity;
  let offset = 0;
  const run = () => {
    const as = identity(auth);
    const error = expired(auth);
    const rows = (state.served.get(table)?.(as) ?? []).filter((r) => filters.every((f) => f(r))).slice(offset, offset + max).map((r) => ({ ...r }));
    record({ as, kind: "select", table, rows, pinned: auth !== undefined });
    return error ? { data: null, error } : { data: rows, error: null };
  };
  const then: Then = (ok, bad) => Promise.resolve(run()).then(ok, bad);
  const builder = {
    setHeader: (name: string, value: string) => {
      if (name.toLowerCase() === "authorization") auth = value;
      return builder;
    },
    select: () => builder,
    eq: (col: string, val: unknown) => { filters.push((r) => r[col] === val); return builder; },
    in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return builder; },
    gte: () => builder,
    lte: () => builder,
    order: () => builder,
    limit: (n: number) => { max = Math.min(max, n); return builder; },
    // as PostgREST: rows from..to inclusive (a page; fetchAllRows reads a table this way, SEC4)
    range: (from: number, to: number) => { offset = from; max = Math.min(max, to - from + 1); return builder; },
    single: () => {
      const res = run();
      return Promise.resolve(res.error ? res : { data: res.data![0] ?? null, error: res.data![0] ? null : { code: "PGRST116", message: "no rows" } });
    },
    maybeSingle: () => {
      const res = run();
      return Promise.resolve(res.error ? res : { data: res.data![0] ?? null, error: null });
    },
    then,
  };
  return builder;
}

/** A server function call, logged as kind "rpc" with its arguments as the one row; refused as refuseTable(fn, ...). */
function rpcBuilder(fn: string, args: Row) {
  let auth: string | undefined;
  const run = () => {
    const as = identity(auth);
    const error = expired(auth) ?? state.refuse.get(fn) ?? null;
    record({ as, kind: "rpc", table: fn, rows: [{ ...args }], pinned: auth !== undefined });
    return error ? { data: null, error } : { data: state.rpcResult.get(fn) ?? null, error: null };
  };
  const then: Then = (ok, bad) => Promise.resolve(run()).then(ok, bad);
  const builder = {
    setHeader: (name: string, value: string) => {
      if (name.toLowerCase() === "authorization") auth = value;
      return builder;
    },
    then,
  };
  return builder;
}

/** What a server function call returns (default null). */
export function serveRpc(fn: string, data: unknown) {
  if (data === undefined) state.rpcResult.delete(fn);
  else state.rpcResult.set(fn, data);
}

export const fakeSupabase = {
  auth: {
    getSession: async () => {
      const result = { data: { session: session() }, error: null };
      state.afterGetSession?.(++state.getSessionCalls);
      return result;
    },
    refreshSession: async () => ({ data: { session: session() }, error: state.uid ? null : { message: "no session" } }),
    /** As auth-js: drops the stored session, then tells listeners (awaiting them), unless `signOutFails`. */
    signOut: async () => {
      if (state.signOutError) return { error: state.signOutError };
      state.uid = null;
      await Promise.all(state.listeners.map(async (l) => l("SIGNED_OUT", null)));
      return { error: null };
    },
    mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) },
    onAuthStateChange: (cb: AuthCallback) => {
      state.listeners.push(cb);
      return { data: { subscription: { unsubscribe: () => { state.listeners = state.listeners.filter((l) => l !== cb); } } } };
    },
  },
  from: (table: string) => ({
    insert: (rows: Row | Row[]) => insertBuilder(table, rows),
    update: (values: Row) => updateBuilder(table, values),
    select: () => selectBuilder(table),
  }),
  rpc: (fn: string, args?: Row) => rpcBuilder(fn, args ?? {}),
  storage: {
    from: (bucket: string) => ({
      upload: async (path: string, _blob: unknown, opts?: { headers?: Record<string, string> }) => {
        const auth = opts?.headers?.Authorization;
        record({ as: identity(auth), kind: "upload", table: `storage:${bucket}`, rows: [], path, pinned: auth !== undefined });
        const error = expired(auth);
        return error ? { data: null, error: { message: error.message } } : { data: { path }, error: null };
      },
    }),
  },
};

/** Switch the session the device sends with, and tell auth listeners (as auth-js does). */
export function signInAs(uid: string | null) {
  state.uid = uid;
  const s = session();
  for (const l of state.listeners) l(uid ? "SIGNED_IN" : "SIGNED_OUT", s);
}

/** Emit any auth event (e.g. INITIAL_SESSION with no session) after setting the stored session to `uid`. */
export function emitAuthEvent(event: string, uid: string | null) {
  state.uid = uid;
  const s = session();
  for (const l of state.listeners) l(event, s);
}

/** What a select on `table` returns to each identity (null: no session). */
export function serveRows(table: string, rowsFor: ((as: string | null) => Row[]) | null) {
  if (rowsFor) state.served.set(table, rowsFor);
  else state.served.delete(table);
}

/** Make supabase.auth.signOut() fail as auth-js does offline (the session stays, no event), or succeed again. */
export function signOutFails(error: { message: string } | null) {
  state.signOutError = error;
}

/** Change the stored session without emitting an event (another tab switched users mid-sync). */
export function swapSessionSilently(uid: string | null) {
  state.uid = uid;
}

/** The user's access token expires and the stored session gets a fresh one (the old token is refused from now on). */
export function expireSessionToken(uid: string) {
  state.tokenGen.set(uid, (state.tokenGen.get(uid) ?? 1) + 1);
}

export const sent = () => state.sent;
export function clearSent() { state.sent = []; }
export function refuseTable(table: string, error: { code: string; message: string } | null) {
  if (error) state.refuse.set(table, error);
  else state.refuse.delete(table);
}
/** Refuse an insert into `table` when any of its rows matches (as an RLS check would). */
export function refuseRowsWhere(table: string, pred: ((row: Row) => boolean) | null) {
  if (pred) state.refuseRow.set(table, pred);
  else state.refuseRow.delete(table);
}
/** Run after every request leaves the device (e.g. to switch the session mid-sync). */
export function afterEachSend(fn: ((req: SentRequest) => void) | null) { state.afterSend = fn; }
/**
 * Run right after each getSession() has read the session (`call` counts calls since the last reset): a
 * switch made here lands between a caller's session check and the request it sends next.
 */
export function afterEachGetSession(fn: ((call: number) => void) | null) {
  state.afterGetSession = fn;
  state.getSessionCalls = 0;
}
export function resetFakeSupabase() {
  state.uid = null;
  state.sent = [];
  state.refuse.clear();
  state.refuseRow.clear();
  state.afterSend = null;
  state.afterGetSession = null;
  state.getSessionCalls = 0;
  state.seq = 0;
  state.tokenGen.clear();
  state.served.clear();
  state.signOutError = null;
  state.rpcResult.clear();
}
