// What the password-reset page reads from the address the auth server sent the browser to, and from the session.

/** The auth server's error for a link that is expired or already used, from the address it sent the browser to. */
export function resetLinkError(hash: string, search: string): string | null {
  const h = new URLSearchParams(hash.replace(/^#/, ""));
  const q = new URLSearchParams(search.replace(/^\?/, ""));
  return h.get("error_code") || h.get("error") || q.get("error_code") || q.get("error") || null;
}

/** An access token's claims, or null when it cannot be read. */
function claimsOf(accessToken: string | undefined | null): Record<string, unknown> | null {
  if (!accessToken) return null;
  try {
    const part = accessToken.split(".")[1] ?? "";
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Whether a session was opened by a password-reset link (its access token's amr names "recovery"), not a sign-in. */
export function isRecoverySession(accessToken: string | undefined | null): boolean {
  const amr = claimsOf(accessToken)?.amr as Array<{ method?: string }> | undefined;
  return Array.isArray(amr) && amr.some((a) => a?.method === "recovery");
}

/** The session id an access token belongs to (kept through refreshes; a new sign-in gets a new one). */
export function sessionIdOf(accessToken: string | undefined | null): string | null {
  const id = claimsOf(accessToken)?.session_id;
  return typeof id === "string" && id ? id : null;
}

// Whether this page load arrived from an auth link carrying a one-time code (a password-reset or invitation link lands
// on /reset-password?code=...). Read when this module loads: the Supabase client module imports it first, so this runs
// before the client exchanges the code and removes it from the address. Tests pass a location of their own.
let atBoot = { path: "", hadCode: false };
export function captureResetLinkAtBoot(loc: { pathname: string; search: string } | undefined =
  typeof window === "undefined" ? undefined : window.location) {
  if (loc) atBoot = { path: loc.pathname, hadCode: new URLSearchParams(loc.search).has("code") };
  return atBoot;
}
captureResetLinkAtBoot();
export const resetLinkAtBoot = () => atBoot;
/** The page has decided on the load's link: it counts once (Back to the page later does not reopen the form). */
export function consumeResetLinkAtBoot() {
  atBoot = { ...atBoot, hadCode: false };
}

// The session a reset link opened, remembered for this tab only, so reloading the page keeps the form (a token refresh
// can drop the "recovery" mark from the session). Keyed by the session's own id, so a later sign-in in the same tab,
// even as the same person, does not match. Cleared once the password is set or a link fails.
const RESET_SESSION_KEY = "pc_reset_link_session";
export function rememberResetSession(accessToken: string | undefined | null) {
  const id = sessionIdOf(accessToken);
  if (!id) return; // no session id to tie it to: a reload asks for a new link
  try { sessionStorage.setItem(RESET_SESSION_KEY, id); } catch { /* storage unavailable: a reload asks for a new link */ }
}
export function resetSessionRemembered(accessToken: string | undefined | null): boolean {
  const id = sessionIdOf(accessToken);
  try { return !!id && sessionStorage.getItem(RESET_SESSION_KEY) === id; } catch { return false; }
}
export function forgetResetSession() {
  try { sessionStorage.removeItem(RESET_SESSION_KEY); } catch { /* nothing to clear */ }
}
