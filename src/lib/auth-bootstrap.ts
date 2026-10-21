/**
 * Sign-in bootstrap helpers (profile → tenant → roles).
 *
 * Audit 2026-09: a failed tenant or roles fetch used to be treated as "this user has no tenant",
 * so a network blip at login showed an established provider's staff the "create your workspace"
 * wizard. Only a genuinely missing profile row means "no workspace yet"; any other failure is
 * retried and then shown as an error with a retry button.
 */

export interface PgLikeError { code?: string; message?: string; status?: number }

/** A profile read that failed only because the row isn't readable yet (tenant-less new user). */
export function isNoProfileRow(err: PgLikeError | null | undefined): boolean {
  if (!err) return false;
  return err.code === "PGRST116" || err.code === "406" || err.status === 406;
}

export class AuthBootstrapError extends Error {
  constructor(public step: "profile" | "tenant" | "roles", cause: PgLikeError | Error | null) {
    super(`${step}: ${(cause as { message?: string } | null)?.message ?? "unknown error"}`);
    this.name = "AuthBootstrapError";
  }
}

/** Run `fn` up to `attempts` times, waiting `delayMs` × attempt between tries. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 400): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw last;
}

/** Whether an auth event starts a NEW user session (show the loader until roles are known). */
export function startsNewSession(event: string, incomingUserId: string | null, loadedUserId: string | null): boolean {
  if (!incomingUserId) return false;
  if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") return false;
  return incomingUserId !== loadedUserId;
}

// Routes where a "session_expired" redirect would loop or be wrong.
const PUBLIC_AUTH_PATHS = new Set([
  "/", "/login", "/signup", "/reset-password", "/forgot-password",
  "/auth/callback", "/family", "/family-portal", "/auditor",
  // The phone sign-in signs a login back out on purpose when it has no worker, participant, family
  // or caseload profile, and then says why. A redirect to /login?reason=session_expired would hide
  // that message behind a false "your session expired" (E2E #18).
  "/m/login",
]);

/** Whether losing the session on `pathname` should send the user to /login?reason=session_expired. */
export function redirectsOnSessionLoss(pathname: string): boolean {
  return !PUBLIC_AUTH_PATHS.has(pathname) && !pathname.startsWith("/family") && !pathname.startsWith("/auditor");
}

/**
 * Whether sign-in should try to link this login to its staff record (link_my_employee_record, E2E #5).
 * An auditor can never have one — and the RPC's UPDATE on employees is refused for them by the
 * auditor write block (42501 → 403 on every page load). A pure participant / family portal identity
 * isn't staff either. Every other role keeps the link (a worker, manager or admin created in HR or by
 * CSV invite is only ever linked here).
 */
export function mayLinkEmployeeRecord(roles: readonly string[]): boolean {
  if (roles.includes("auditor")) return false;
  if (roles.length > 0 && roles.every((r) => r === "client" || r === "family")) return false;
  return true;
}
