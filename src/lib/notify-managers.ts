import { dbRpc } from "@/integrations/supabase/db";

export interface ManagerNotice {
  title: string;
  message: string;
  type?: "info" | "success" | "warning" | "error";
  link?: string;
}

/**
 * Tell every manager / company admin of the caller's tenant through notify_tenant_managers() — the
 * definer RPC that reaches them all (a client-side user_roles lookup only sees what RLS shows the caller).
 *
 * Resolves with null once the notice is recorded, or with the reason it was not. It never throws, and it
 * never reports a refused call as delivered: dbRpc resolves a refusal as { error } rather than rejecting,
 * so a caller that only attached a rejection handler would have treated it as sent.
 */
export async function notifyTenantManagers(n: ManagerNotice): Promise<string | null> {
  try {
    const { error } = await dbRpc<number>("notify_tenant_managers", {
      _title: n.title,
      _message: n.message,
      _type: n.type ?? "warning",
      _link: n.link ?? "/manager-dashboard",
    });
    return error ? error.message || "the notice was refused" : null;
  } catch (e) {
    return e instanceof Error && e.message ? e.message : "the notice could not be sent";
  }
}
