// Which Basiq identity basiq-sync may read with the platform's SERVER_ACCESS token (task #12 round 3, F1).
//
// basiq_connections.basiq_user_id / connection_id used to be client-writable, so a member of tenant A could point a
// connection of A at tenant B's Basiq user and have basiq-sync pull B's bank transactions into A. The columns are
// server-only now (migration 20261029152000), and as a second line basiq-sync trusts a connection's Basiq user only
// when the server recorded it: profiles.basiq_user_id, which only basiq-connect writes (service role) when it creates
// the Basiq user for that login. The connection's Basiq user must be recorded on at least one profile, and every
// profile it is recorded on must be in the connection's tenant.
//
// Pure functions (no Deno or network globals) so they can be checked outside the edge runtime.

export type BasiqIdentityRefusal = "missing_basiq_ids" | "basiq_user_not_recorded" | "basiq_user_of_another_tenant";

export interface BasiqConnectionIds {
  tenant_id: string | null;
  basiq_user_id: string | null;
  connection_id: string | null;
}

/** The profiles that carry this Basiq user id (as the service role reads them): their tenants. */
export interface RecordedBasiqOwner {
  tenant_id: string | null;
}

/**
 * Null when the connection's Basiq user is the one the server recorded for a login of the connection's tenant;
 * otherwise why the connection must not be synced.
 */
export function basiqIdentityRefusal(
  conn: BasiqConnectionIds,
  owners: RecordedBasiqOwner[] | null | undefined,
): BasiqIdentityRefusal | null {
  const userId = (conn.basiq_user_id ?? "").trim();
  const connectionId = (conn.connection_id ?? "").trim();
  if (!conn.tenant_id || !userId || !connectionId) return "missing_basiq_ids";
  const list = owners ?? [];
  if (list.length === 0) return "basiq_user_not_recorded";
  if (list.some((o) => o.tenant_id !== conn.tenant_id)) return "basiq_user_of_another_tenant";
  return null;
}

/** The Basiq transactions request for one connection, with both ids encoded into the URL. */
export function basiqTransactionsUrl(apiBase: string, basiqUserId: string, connectionId: string, limit = 500): string {
  const filter = `connection.id.eq('${connectionId.replace(/'/g, "")}')`;
  return `${apiBase}/users/${encodeURIComponent(basiqUserId)}/transactions?filter=${encodeURIComponent(filter)}&limit=${limit}`;
}
