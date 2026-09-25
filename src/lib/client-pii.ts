/**
 * Client PII read seam. The plaintext `clients.ndis_number` / `aged_care_number`
 * columns are encrypted at rest and nulled (PII cutover — docs/PII_CUTOVER_RUNBOOK.md),
 * so any place that needs the FULL value must decrypt on demand via the gated,
 * audit-logged `decrypt_client_pii(_client_id)` RPC (staff-only, tenant-scoped).
 *
 * For display-only surfaces, prefer `maskNdis` — never fetch the full value just to
 * show it in a list.
 */
import { dbRpc } from "@/integrations/supabase/db";

export type ClientPii = { ndis_number: string | null; aged_care_number: string | null };

const EMPTY: ClientPii = { ndis_number: null, aged_care_number: null };

/** Decrypt one client's PII. Returns nulls if not permitted or not found. */
export async function getClientPii(clientId: string): Promise<ClientPii> {
  if (!clientId) return { ...EMPTY };
  const { data } = await dbRpc<ClientPii | ClientPii[]>("decrypt_client_pii", { _client_id: clientId });
  const row = Array.isArray(data) ? data[0] : data;
  return { ndis_number: row?.ndis_number ?? null, aged_care_number: row?.aged_care_number ?? null };
}

/** Decrypt many clients' PII, keyed by client id. Sequential to keep the audit trail 1:1. */
export async function getClientPiiMap(clientIds: string[]): Promise<Record<string, ClientPii>> {
  const out: Record<string, ClientPii> = {};
  for (const id of Array.from(new Set(clientIds.filter(Boolean)))) {
    out[id] = await getClientPii(id);
  }
  return out;
}

/**
 * Decrypt many participants' NDIS numbers in one round trip (decrypt_clients_ndis: manager+, own
 * tenant, one audit row per participant). Throws on a failed call — a claim file must never be
 * built from a partial or empty result.
 */
export async function getClientsNdis(clientIds: string[]): Promise<Record<string, string | null>> {
  const ids = Array.from(new Set(clientIds.filter(Boolean)));
  if (ids.length === 0) return {};
  const { data, error } = await dbRpc<Array<{ client_id: string; ndis_number: string | null }>>("decrypt_clients_ndis", { _client_ids: ids });
  if (error) throw new Error(`Couldn't read participants' NDIS numbers: ${error.message}`);
  const out: Record<string, string | null> = {};
  for (const r of data ?? []) out[r.client_id] = r.ndis_number;
  return out;
}

/** Mask an NDIS/Aged-Care number for display: last 3 digits only. */
export function maskNdis(v: string | null | undefined): string {
  const s = String(v ?? "").trim();
  if (!s) return "—";
  if (s.length <= 3) return "••••";
  return "•••• " + s.slice(-3);
}
