// Worker design → offline: "Leave, expense, unavailability and timesheet forms all queue offline"
// and offers accepted offline send on reconnect. Submissions made with no signal wait on this phone
// and are sent, in order, when it's back online.
import { useSyncExternalStore } from "react";

export type QueueKind = "offer" | "timesheet" | "unav" | "leave" | "expense";
export interface QueueItem {
  id: string;
  kind: QueueKind;
  fn: string;
  args: Record<string, unknown>;
  /** What the list shows while it waits (title / sub, already worded). */
  display: { title: string; sub: string; ref?: string };
  at: number;
}

const KEY = "pc_wm_queue";
const listeners = new Set<() => void>();
let cache: QueueItem[] | null = null;
let flushing = false;

function read(): QueueItem[] {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { cache = []; }
  return cache!;
}
function write(items: QueueItem[]) {
  cache = items;
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* storage full / private mode */ }
  listeners.forEach((l) => l());
}

export const queued = () => read();
export function enqueue(item: Omit<QueueItem, "id" | "at">): QueueItem {
  const full = { ...item, id: `q${Date.now()}${Math.random().toString(36).slice(2, 6)}`, at: Date.now() };
  write([...read(), full]);
  return full;
}
export function dequeue(id: string) { write(read().filter((i) => i.id !== id)); }

export function useQueue(kind?: QueueKind): QueueItem[] {
  const all = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, read, read);
  return kind ? all.filter((i) => i.kind === kind) : all;
}

export const isNetworkError = (msg: string | undefined) =>
  (typeof navigator !== "undefined" && !navigator.onLine) || /failed to fetch|network|load failed|fetch failed/i.test(msg ?? "");

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;

/** Sends what's waiting. Stops at the first network failure; a server refusal drops that item and
 *  is reported back so the worker is told. */
export async function flushQueue(token: string, rpc: Rpc): Promise<{ sent: QueueItem[]; refused: Array<{ item: QueueItem; message: string }> }> {
  const sent: QueueItem[] = [];
  const refused: Array<{ item: QueueItem; message: string }> = [];
  if (flushing) return { sent, refused };   // one sender at a time — never send an item twice
  flushing = true;
  try {
    for (const item of [...read()]) {
      let res: { error: { message: string } | null };
      try { res = await rpc(item.fn, { _session_token: token, ...item.args }); } catch (e) { res = { error: { message: String((e as Error)?.message ?? e) } }; }
      if (res.error && isNetworkError(res.error.message)) break;
      dequeue(item.id);
      if (res.error) refused.push({ item, message: res.error.message }); else sent.push(item);
    }
  } finally { flushing = false; }
  return { sent, refused };
}
