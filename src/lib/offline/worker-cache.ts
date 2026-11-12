import { offlineDb, type CachedShift, type CachedAttendance } from "./db";
import { getSignedInUserId } from "./owner";
import { readOwnCache, writeOwnCache } from "./own-data";

/**
 * Worker-portal offline cache — scoped and hygienic.
 *
 * The shared cacheShifts()/cacheAttendance() helpers cache the whole tenant's rows, which is wrong for
 * a field worker's device (and a leak risk on a shared device). These helpers cache ONLY the signed-in
 * worker's own shifts/attendance, and prune everything else on every write, so the cache can never hold
 * another worker's data (e.g. after a shared-device handover). Each write stamps cacheMeta so the UI can
 * be honest about how stale the offline copy is.
 *
 * Like every read cache (own-data.ts, task #12 H2), these tables hold the signed-in user's rows only: writes go
 * through writeOwnCache as the signed-in user, and reads return nothing unless the cache is theirs.
 */

const SHIFTS_META = "worker_shifts";
const ATTENDANCE_META = "worker_attendance";

type ShiftRow = CachedShift & { client_segment?: string | null };
type AttRow = CachedAttendance & { client_name?: string | null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function cacheWorkerShifts(employeeId: string, rows: any[]): Promise<void> {
  try {
    const mapped: ShiftRow[] = (rows ?? []).map((s) => ({
      id: s.id, tenant_id: s.tenant_id, client_id: s.client_id, employee_id: s.employee_id,
      shift_date: s.shift_date, start_time: s.start_time, end_time: s.end_time, status: s.status,
      compliance_status: s.compliance_status, checklist_id: s.checklist_id, notes: s.notes,
      completed_at: s.completed_at, created_at: s.created_at, updated_at: s.updated_at,
      client_name: s.clients?.name ?? s.client_name ?? undefined,
      client_segment: s.clients?.segment ?? s.segment ?? null,
    }));
    await writeOwnCache(await getSignedInUserId(), async (c) => {
      // Hygiene: drop any shift not belonging to this worker (stale / previous device user), then replace.
      await c.shifts.where("employee_id").notEqual(employeeId).delete();
      await c.shifts.where("employee_id").equals(employeeId).delete();
      if (mapped.length) await c.shifts.bulkPut(mapped);
      await c.cacheMeta.put({ table_name: SHIFTS_META, last_refreshed_at: new Date().toISOString(), record_count: mapped.length });
    });
  } catch { /* cache write is best-effort */ }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readWorkerShifts(employeeId: string): Promise<any[]> {
  const rows = (await readOwnCache("shifts", await getSignedInUserId(), (t) => t.where("employee_id").equals(employeeId).toArray())) as ShiftRow[];
  return rows
    .map((r) => ({ ...r, clients: { name: r.client_name ?? null, segment: r.client_segment ?? null } }))
    .sort((a, b) => (a.shift_date < b.shift_date ? -1 : a.shift_date > b.shift_date ? 1 : 0));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function cacheWorkerAttendance(employeeId: string, rows: any[]): Promise<void> {
  try {
    const mapped: AttRow[] = (rows ?? []).map((r) => ({
      id: r.id, tenant_id: r.tenant_id, client_id: r.client_id, employee_id: r.employee_id,
      check_in: r.check_in, check_out: r.check_out, check_in_lat: r.check_in_lat, check_in_lng: r.check_in_lng,
      check_out_lat: r.check_out_lat, check_out_lng: r.check_out_lng, worked_hours: r.worked_hours,
      client_name: r.clients?.name ?? r.client_name ?? undefined,
    }));
    await writeOwnCache(await getSignedInUserId(), async (c) => {
      await c.attendance.where("employee_id").notEqual(employeeId).delete();
      await c.attendance.where("employee_id").equals(employeeId).delete();
      if (mapped.length) await c.attendance.bulkPut(mapped);
      await c.cacheMeta.put({ table_name: ATTENDANCE_META, last_refreshed_at: new Date().toISOString(), record_count: mapped.length });
    });
  } catch { /* best-effort */ }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readWorkerAttendance(employeeId: string): Promise<any[]> {
  const rows = (await readOwnCache("attendance", await getSignedInUserId(), (t) => t.where("employee_id").equals(employeeId).toArray())) as AttRow[];
  return rows
    .map((r) => ({ ...r, clients: { name: r.client_name ?? null } }))
    .sort((a, b) => (a.check_in < b.check_in ? 1 : a.check_in > b.check_in ? -1 : 0));
}

/** Most-recent refresh time across the worker caches, for honest staleness display (null if never cached). */
export async function getWorkerCacheStamp(): Promise<string | null> {
  const metas = await readOwnCache("cacheMeta", await getSignedInUserId(), (t) => t.where("table_name").anyOf([SHIFTS_META, ATTENDANCE_META]).toArray());
  if (!metas.length) return null;
  return metas.map((m) => m.last_refreshed_at).sort().pop() ?? null;
}

/** Clear the worker caches — call on sign-out / employee handover to avoid stale data on shared devices. */
export async function clearWorkerCache(): Promise<void> {
  try {
    await offlineDb.shifts.clear();
    await offlineDb.attendance.clear();
    await offlineDb.cacheMeta.where("table_name").anyOf([SHIFTS_META, ATTENDANCE_META]).delete();
  } catch { /* best-effort */ }
}
