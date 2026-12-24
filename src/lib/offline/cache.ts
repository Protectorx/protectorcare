import { orgDateOf, orgToday } from "@/lib/org-date";
import type { CachedAttendance, CachedShift, CacheMeta } from "./db";
import { fetchAllRows } from "@/lib/paged-query";

import { supabase } from "@/integrations/supabase/client";
import { asSession, getSignedInUserId } from "./owner";
import { cacheRefreshIdentity, readOwnCache, writeOwnCache } from "./own-data";

/** The most rows one offline cache keeps of a table. */
const OFFLINE_MAX_ROWS = 20_000;

/*
 * The offline read caches (task #12 H2: they hold one user's rows at a time, see own-data.ts). Each refresh
 * reads as the signed-in user, with that session's token, and writes through writeOwnCache as theirs; a
 * refresh that finishes after that user signed out, or after another user signed in, writes nothing. A failed
 * read keeps the cache as it was (the stale copy is still that user's own).
 */

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours
const AUTH = "Authorization";

const meta = (tableName: string, count: number): CacheMeta => ({
  table_name: tableName,
  last_refreshed_at: new Date().toISOString(),
  record_count: count,
});

/** How old each of the signed-in user's caches is (none when the caches hold no rows of theirs). */
export async function getCacheStaleness(): Promise<{ table: string; staleMs: number }[]> {
  const metas = await readOwnCache("cacheMeta", await getSignedInUserId());
  const now = Date.now();
  return metas.map(m => ({
    table: m.table_name,
    staleMs: now - new Date(m.last_refreshed_at).getTime(),
  }));
}

export async function isAnyCacheStale(): Promise<boolean> {
  const staleness = await getCacheStaleness();
  if (staleness.length === 0) return false; // Never cached yet — not stale, just empty
  return staleness.some(s => s.staleMs > STALE_THRESHOLD_MS);
}

/** A client_shifts row as the cache queries select it (with the worker's and client's names). */
type ShiftWithNames = Omit<CachedShift, "employee_name" | "client_name"> & {
  employees?: { full_name?: string | null } | null;
  clients?: { name?: string | null } | null;
};

const toCachedShift = (s: ShiftWithNames): CachedShift => ({
  id: s.id,
  tenant_id: s.tenant_id,
  client_id: s.client_id,
  employee_id: s.employee_id,
  shift_date: s.shift_date,
  start_time: s.start_time,
  end_time: s.end_time,
  status: s.status,
  compliance_status: s.compliance_status,
  checklist_id: s.checklist_id,
  notes: s.notes,
  completed_at: s.completed_at,
  created_at: s.created_at,
  updated_at: s.updated_at,
  employee_name: s.employees?.full_name,
  client_name: s.clients?.name,
});

export async function cacheShifts(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    const { data, error } = await supabase
      .from("client_shifts")
      .select("*, employees(full_name), clients(name)")
      .order("shift_date", { ascending: false })
      .limit(200)
      .setHeader(AUTH, asSession(who.token)[AUTH]);
    if (error || !data) return;
    const mapped = (data as ShiftWithNames[]).map(toCachedShift);
    await writeOwnCache(who.uid, async (c) => {
      await c.shifts.bulkPut(mapped);
      await c.cacheMeta.put(meta("shifts", mapped.length));
    });
  } catch { /* offline or network error — use stale cache */ }
}

export async function cacheClients(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    // every client, a page at a time (the data API returns at most 1,000 rows a request; SEC4)
    const { rows: data } = await fetchAllRows<any>((from, to) => supabase
      .from("clients")
      .select("id, tenant_id, name, email, phone, address, status")
      .order("name")
      .order("id")
      .range(from, to)
      .setHeader(AUTH, asSession(who.token)[AUTH]), { max: OFFLINE_MAX_ROWS, overMax: "truncate" });
    await writeOwnCache(who.uid, async (c) => {
      // the list replaces what was cached: a client the user may no longer read (an assignment ended, or the
      // narrower clients_select of 20261224204700) leaves the device at the next refresh
      await c.clients.clear();
      await c.clients.bulkPut(data);
      await c.cacheMeta.put(meta("clients", data.length));
    });
  } catch { /* keep the stale cache */ }
}

export async function cacheChecklists(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    const { data: lists, error: listsError } = await supabase
      .from("compliance_checklists")
      .select("id, tenant_id, name, is_default, is_active")
      .eq("is_active", true)
      .setHeader(AUTH, asSession(who.token)[AUTH]);
    if (!listsError && lists) {
      await writeOwnCache(who.uid, async (c) => {
        await c.checklists.bulkPut(lists);
        await c.cacheMeta.put(meta("checklists", lists.length));
      });
    }

    const { data: items, error: itemsError } = await supabase
      .from("compliance_checklist_items")
      .select("*")
      .order("sort_order")
      .setHeader(AUTH, asSession(who.token)[AUTH]);
    if (!itemsError && items) {
      await writeOwnCache(who.uid, async (c) => {
        await c.checklistItems.bulkPut(items);
        await c.cacheMeta.put(meta("checklistItems", items.length));
      });
    }
  } catch { /* keep the stale cache */ }
}

export async function cacheEmployees(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    const { data, error } = await supabase
      .from("employees")
      .select("id, full_name, user_id, is_active")
      .eq("is_active", true)
      .setHeader(AUTH, asSession(who.token)[AUTH]);
    if (error || !data) return;
    await writeOwnCache(who.uid, async (c) => {
      await c.employees.bulkPut(data);
      await c.cacheMeta.put(meta("employees", data.length));
    });
  } catch { /* keep the stale cache */ }
}

/** A client_attendance row as the cache query selects it (with the worker's name). */
type AttendanceWithName = Omit<CachedAttendance, "employee_name"> & { employees?: { full_name?: string | null } | null };

export async function cacheAttendance(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    const { data, error } = await supabase
      .from("client_attendance")
      .select("*, employees(full_name)")
      .order("check_in", { ascending: false })
      .limit(100)
      .setHeader(AUTH, asSession(who.token)[AUTH]);
    if (error || !data) return;
    const mapped: CachedAttendance[] = (data as AttendanceWithName[]).map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      client_id: r.client_id,
      employee_id: r.employee_id,
      check_in: r.check_in,
      check_out: r.check_out,
      check_in_lat: r.check_in_lat,
      check_in_lng: r.check_in_lng,
      check_out_lat: r.check_out_lat,
      check_out_lng: r.check_out_lng,
      worked_hours: r.worked_hours,
      employee_name: r.employees?.full_name,
    }));
    await writeOwnCache(who.uid, async (c) => {
      await c.attendance.bulkPut(mapped);
      await c.cacheMeta.put(meta("attendance", mapped.length));
    });
  } catch { /* keep the stale cache */ }
}

/**
 * Pre-fetch shifts for the next 7 days for fast offline access.
 */
export async function prefetchDailyShifts(employeeId?: string) {
  if (!navigator.onLine) return;
  try {
    const who = await cacheRefreshIdentity();
    if (!who) return;
    const today = orgToday();
    const next7 = orgDateOf(Date.now() + 7 * 86400000);
    // a page at a time (the data API returns at most 1,000 rows a request; SEC4)
    const { rows: data } = await fetchAllRows<any>((from, to) => {
      let q = supabase
        .from("client_shifts")
        .select("*, employees(full_name), clients(name)")
        .gte("shift_date", today)
        .lte("shift_date", next7)
        .order("shift_date")
        .order("id");
      if (employeeId) q = q.eq("employee_id", employeeId);
      return q.range(from, to).setHeader(AUTH, asSession(who.token)[AUTH]);
    }, { max: OFFLINE_MAX_ROWS, overMax: "truncate" });
    const mapped = (data as ShiftWithNames[]).map(toCachedShift);
    await writeOwnCache(who.uid, (c) => c.shifts.bulkPut(mapped));
  } catch { /* keep the stale cache */ }
}

/**
 * Refresh all critical caches for field workers.
 */
export async function refreshAllCaches(tenantId: string) {
  await Promise.all([
    cacheShifts(tenantId),
    cacheClients(tenantId),
    cacheChecklists(tenantId),
    cacheEmployees(tenantId),
    cacheAttendance(tenantId),
  ]);
}
