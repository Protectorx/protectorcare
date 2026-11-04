/**
 * A supabase client stand-in for the offline-queue tests: one switchable session (the user every request is
 * sent as) and a log of every request that left the "device". Use with
 * `vi.mock("@/integrations/supabase/client", async () => ({ supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase }))`.
 *
 * audit_logs inserts are checked the way the database checks a client audit row after task #12 G4
 * (user_id = auth.uid()): a row naming anyone else is refused with 42501, so a test can see a writer comply.
 */

type Row = Record<string, unknown>;
type AuthCallback = (event: string, session: { user: { id: string } } | null) => void;

export interface SentRequest {
  as: string | null;
  kind: "insert" | "update" | "upload";
  table: string;
  rows: Row[];
  match?: Row;
  path?: string;
}

const state = {
  uid: null as string | null,
  sent: [] as SentRequest[],
  refuse: new Map<string, { code: string; message: string }>(),
  refuseRow: new Map<string, (row: Row) => boolean>(),
  afterSend: null as ((req: SentRequest) => void) | null,
  listeners: [] as AuthCallback[],
  seq: 0,
};

const session = () =>
  state.uid
    ? { user: { id: state.uid }, access_token: `token-${state.uid}`, refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600 }
    : null;

function record(req: SentRequest) {
  state.sent.push(req);
  state.afterSend?.(req);
}

function refusal(table: string, rows: Row[]) {
  if (table === "audit_logs" && rows.some((r) => r.user_id !== state.uid)) {
    return { code: "42501", message: 'new row violates row-level security policy for table "audit_logs"' };
  }
  const bad = state.refuseRow.get(table);
  if (bad && rows.some(bad)) return { code: "42501", message: `new row violates row-level security policy for table "${table}"` };
  return state.refuse.get(table) ?? null;
}

function insertBuilder(table: string, input: Row | Row[]) {
  const rows = (Array.isArray(input) ? input : [input]).map((r) => ({ ...r }));
  const run = () => {
    const as = state.uid;
    const error = refusal(table, rows);
    record({ as, kind: "insert", table, rows });
    if (error) return { data: null, error };
    const out = rows.map((r) => ({ id: `srv-${++state.seq}`, ...r }));
    return { data: out, error: null };
  };
  const single = () => {
    const res = run();
    return Promise.resolve(res.error ? res : { data: res.data![0], error: null });
  };
  return {
    select: () => ({ single, then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad) }),
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
  };
}

function updateBuilder(table: string, values: Row) {
  return {
    eq: (col: string, val: unknown) => {
      const run = () => {
        const error = state.refuse.get(table) ?? null;
        record({ as: state.uid, kind: "update", table, rows: [{ ...values }], match: { [col]: val } });
        return { data: null, error };
      };
      return { then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad) };
    },
  };
}

export const fakeSupabase = {
  auth: {
    getSession: async () => ({ data: { session: session() }, error: null }),
    refreshSession: async () => ({ data: { session: session() }, error: state.uid ? null : { message: "no session" } }),
    onAuthStateChange: (cb: AuthCallback) => {
      state.listeners.push(cb);
      return { data: { subscription: { unsubscribe: () => { state.listeners = state.listeners.filter((l) => l !== cb); } } } };
    },
  },
  from: (table: string) => ({
    insert: (rows: Row | Row[]) => insertBuilder(table, rows),
    update: (values: Row) => updateBuilder(table, values),
  }),
  storage: {
    from: (bucket: string) => ({
      upload: async (path: string, _blob: unknown, _opts?: unknown) => {
        record({ as: state.uid, kind: "upload", table: `storage:${bucket}`, rows: [], path });
        return { data: { path }, error: null };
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

/** Change the stored session without emitting an event (another tab switched users mid-sync). */
export function swapSessionSilently(uid: string | null) {
  state.uid = uid;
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
export function resetFakeSupabase() {
  state.uid = null;
  state.sent = [];
  state.refuse.clear();
  state.refuseRow.clear();
  state.afterSend = null;
  state.seq = 0;
}
