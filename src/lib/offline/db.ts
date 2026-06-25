import Dexie, { type Table } from "dexie";

export interface CachedShift {
  id: string;
  tenant_id: string;
  client_id: string;
  employee_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  status: string;
  compliance_status: string;
  checklist_id?: string;
  notes?: string;
  completed_at?: string;
  created_at: string;
  updated_at: string;
  employee_name?: string;
  client_name?: string;
}

export interface CachedClient {
  id: string;
  tenant_id: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  status: string;
}

export interface CachedChecklist {
  id: string;
  tenant_id: string;
  name: string;
  is_default?: boolean;
  is_active?: boolean;
}

export interface CachedChecklistItem {
  id: string;
  checklist_id: string;
  tenant_id: string;
  label: string;
  description?: string;
  item_type: string;
  is_mandatory?: boolean;
  requires_photo?: boolean;
  requires_notes?: boolean;
  condition_trigger?: string;
  options?: any;
  sort_order?: number;
}

export interface CachedEmployee {
  id: string;
  tenant_id?: string;
  full_name: string;
  user_id?: string;
  is_active: boolean;
}

export interface CachedAttendance {
  id: string;
  tenant_id: string;
  client_id: string;
  employee_id: string;
  check_in: string;
  check_out?: string;
  check_in_lat?: number;
  check_in_lng?: number;
  check_out_lat?: number;
  check_out_lng?: number;
  worked_hours?: number;
  employee_name?: string;
}

export type SyncStatus = "pending" | "syncing" | "synced" | "failed" | "conflict" | "manual_intervention";

export interface SyncQueueItem {
  id?: number;
  temp_id: string;
  table: string;
  action: "insert" | "update";
  payload: Record<string, any>;
  created_at: string;
  status: SyncStatus;
  retries: number;
  max_retries: number;
  last_error?: string;
  depends_on?: string;
  server_id?: string;
  synced_at?: string;
}

export interface OfflineAuditEntry {
  id?: number;
  user_id?: string;
  tenant_id?: string;
  shift_id?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  timestamp: string;
  offline: boolean;
  device_info?: string;
  metadata?: Record<string, any>;
  synced: boolean;
}

export interface CachedFile {
  id?: number;
  temp_id: string;
  file_name: string;
  mime_type: string;
  blob: Blob;
  size: number;
  hash?: string;
  storage_path?: string;
  uploaded: boolean;
  created_at: string;
  upload_progress?: number;
}

export interface CachedSession {
  id: string; // always "current"
  user_id: string;
  tenant_id?: string;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  cached_at: string;
  offline_session_start?: string;
  profile?: Record<string, any>;
}

export interface CacheMeta {
  table_name: string;
  last_refreshed_at: string;
  record_count: number;
}

class OfflineDatabase extends Dexie {
  shifts!: Table<CachedShift, string>;
  clients!: Table<CachedClient, string>;
  checklists!: Table<CachedChecklist, string>;
  checklistItems!: Table<CachedChecklistItem, string>;
  employees!: Table<CachedEmployee, string>;
  attendance!: Table<CachedAttendance, string>;
  syncQueue!: Table<SyncQueueItem, number>;
  auditLog!: Table<OfflineAuditEntry, number>;
  files!: Table<CachedFile, number>;
  sessions!: Table<CachedSession, string>;
  cacheMeta!: Table<CacheMeta, string>;

  constructor() {
    super("ndis-compliance-offline");
    this.version(1).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at",
      auditLog: "++id, tenant_id, user_id, synced, timestamp",
      files: "++id, temp_id, uploaded",
      sessions: "id",
    });
    this.version(2).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at",
      auditLog: "++id, tenant_id, user_id, synced, timestamp",
      files: "++id, temp_id, uploaded",
      sessions: "id",
      cacheMeta: "table_name",
    });
  }
}

export const offlineDb = new OfflineDatabase();
