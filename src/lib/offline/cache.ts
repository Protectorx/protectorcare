import { offlineDb } from "./db";
import { supabase } from "@/integrations/supabase/client";

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours

async function updateCacheMeta(tableName: string, count: number) {
  await offlineDb.cacheMeta.put({
    table_name: tableName,
    last_refreshed_at: new Date().toISOString(),
    record_count: count,
  });
}

export async function getCacheStaleness(): Promise<{ table: string; staleMs: number }[]> {
  const metas = await offlineDb.cacheMeta.toArray();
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

export async function cacheShifts(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const { data, error } = await supabase
      .from("client_shifts")
      .select("*, employees(full_name), clients(name)")
      .order("shift_date", { ascending: false })
      .limit(200);
    if (error || !data) return;
    const mapped = data.map((s: any) => ({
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
    }));
    await offlineDb.shifts.bulkPut(mapped);
    await updateCacheMeta("shifts", mapped.length);
  } catch { /* offline or network error — use stale cache */ }
}

export async function cacheClients(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const { data } = await supabase.from("clients").select("id, tenant_id, name, email, phone, address, status").order("name");
    if (data) {
      await offlineDb.clients.bulkPut(data);
      await updateCacheMeta("clients", data.length);
    }
  } catch {}
}

export async function cacheChecklists(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const { data: lists } = await supabase
      .from("compliance_checklists")
      .select("id, tenant_id, name, is_default, is_active")
      .eq("is_active", true);
    if (lists) {
      await offlineDb.checklists.bulkPut(lists as any);
      await updateCacheMeta("checklists", lists.length);
    }

    const { data: items } = await supabase
      .from("compliance_checklist_items")
      .select("*")
      .order("sort_order");
    if (items) {
      await offlineDb.checklistItems.bulkPut(items as any);
      await updateCacheMeta("checklistItems", items.length);
    }
  } catch {}
}

export async function cacheEmployees(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const { data } = await supabase.from("employees").select("id, full_name, user_id, is_active").eq("is_active", true);
    if (data) {
      await offlineDb.employees.bulkPut(data as any);
      await updateCacheMeta("employees", data.length);
    }
  } catch {}
}

export async function cacheAttendance(tenantId: string) {
  if (!navigator.onLine) return;
  try {
    const { data } = await supabase
      .from("client_attendance")
      .select("*, employees(full_name)")
      .order("check_in", { ascending: false })
      .limit(100);
    if (data) {
      const mapped = data.map((r: any) => ({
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
      await offlineDb.attendance.bulkPut(mapped);
      await updateCacheMeta("attendance", mapped.length);
    }
  } catch {}
}

/**
 * Pre-fetch shifts for the next 7 days for fast offline access.
 */
export async function prefetchDailyShifts(employeeId?: string) {
  if (!navigator.onLine) return;
  try {
    const today = new Date().toISOString().split("T")[0];
    const next7 = new Date(Date.now() + 7 * 86400000).toISOString().split("T")[0];
    let q = supabase
      .from("client_shifts")
      .select("*, employees(full_name), clients(name)")
      .gte("shift_date", today)
      .lte("shift_date", next7)
      .order("shift_date");
    if (employeeId) q = q.eq("employee_id", employeeId);
    const { data } = await q;
    if (data) {
      const mapped = data.map((s: any) => ({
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
      }));
      await offlineDb.shifts.bulkPut(mapped);
    }
  } catch {}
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
