/**
 * Removes the stored files of organisations whose data has been purged (SEC6, migration 20261226060400).
 *
 * public.purge_lapsed_tenant deletes a closed organisation's rows in the database and lists its stored files in
 * tenant_purge_files; files must go through the Storage API, so public.run_tenant_purges (pg_cron
 * "tenant-data-purge", daily) calls this route through pg_net with the vault service_role JWT. It:
 *   1. claims files to remove (tenant_purge_pending_files: at most 5 attempts per file, SKIP LOCKED);
 *   2. removes them, bucket by bucket, at most 100 paths a call;
 *   3. records each call's outcome (record_tenant_purge_files): a removed file's row goes and the purge's
 *      files_deleted count rises; a purge reaches status purged when its last file has gone. A failed call keeps
 *      its files for the next run, with the Storage API's error.
 * Service-role callers only. An RPC error is a 500, never an empty success.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { purgeBatches, type PendingPurgeFile } from "../_shared/tenant-purge-files.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const MAX_ROUNDS = 10;

export async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!isServiceRoleAuth(req)) return json(403, { error: "forbidden" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let removed = 0;
  let failed = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { data: rows, error } = await admin.rpc("tenant_purge_pending_files", { _limit: 500 });
    if (error) {
      console.error("tenant_purge_pending_files failed", error.message);
      return json(500, { error: "claim_failed", detail: error.message, removed, failed });
    }
    const claimed = (rows ?? []) as PendingPurgeFile[];
    if (claimed.length === 0) break;
    for (const [bucket, names] of purgeBatches(claimed)) {
      const { error: rmErr } = await admin.storage.from(bucket).remove(names);
      const { error: recErr } = await admin.rpc("record_tenant_purge_files", {
        _bucket_id: bucket,
        _names: names,
        _removed: !rmErr,
        _error: rmErr ? rmErr.message : null,
      });
      if (recErr) {
        console.error("record_tenant_purge_files failed", recErr.message);
        return json(500, { error: "record_failed", detail: recErr.message, removed, failed });
      }
      if (rmErr) failed += names.length;
      else removed += names.length;
    }
  }
  return json(200, { removed, failed });
}
