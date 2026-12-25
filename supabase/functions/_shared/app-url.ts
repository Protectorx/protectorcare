// The app's own address, for every link an edge function builds into the app (board task CFG2). This covers
// invites, password-reset redirects, worker setup, e-signing, the family portal, billing and checkout returns,
// and OAuth callbacks. The links often carry a token.
//
// It comes from one setting, the APP_URL secret: https://app.protectorcare.com.au or https://app.prtcas.com.au,
// whichever the owner makes canonical. There is no fallback. In particular it never falls back to the marketing
// site at prtcas.com.au, a separate project: links sent there do not work, and their tokens end up in that
// project's logs. A function that needs the address and has none fails loudly with app_url_not_configured instead
// of sending a broken link. The same rule holds for the browser bundle (scripts/app-url.mjs) and the database
// (public.app_url()).

/** The marketing site's hosts: never the app's address. */
export const MARKETING_HOSTS = ["prtcas.com.au", "www.prtcas.com.au"];

/** Thrown when APP_URL is missing or unusable. `code` is the error string functions return. */
export class AppUrlError extends Error {
  readonly code = "app_url_not_configured";
  constructor(problem: string) {
    super(`APP_URL: ${problem} Set the APP_URL secret to the app's own address, for example https://app.protectorcare.com.au.`);
    this.name = "AppUrlError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

type Env = { get(key: string): string | undefined };
const runtimeEnv = (): Env | undefined => (globalThis as { Deno?: { env: Env } }).Deno?.env;

/**
 * The app's origin from APP_URL, without a trailing slash. It must be https (http is accepted for a local host,
 * for `supabase functions serve`), with no path, query, credentials or trailing dot, and must not be the
 * marketing site. Throws AppUrlError otherwise.
 */
export function appUrl(env: Env | undefined = runtimeEnv()): string {
  const raw = (env?.get("APP_URL") ?? "").trim();
  if (!raw) throw new AppUrlError("it is not set.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AppUrlError(`"${raw}" is not a URL (it needs https:// in front).`);
  }
  const host = url.hostname.replace(/\.+$/, "");
  if (MARKETING_HOSTS.includes(host)) {
    throw new AppUrlError(`"${raw}" is the marketing site, not the app: links sent there do not work and leak their tokens into that site's logs.`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))) {
    throw new AppUrlError(`"${raw}" must start with https://.`);
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || url.hostname.endsWith(".")) {
    throw new AppUrlError(`"${raw}" must be the app's origin alone, with no path, query, sign-in details or trailing dot.`);
  }
  return url.origin;
}

/** A link into the app: `path` must start with "/". Throws AppUrlError when APP_URL is not usable. */
export function appLink(path: string, env?: Env): string {
  if (!path.startsWith("/")) throw new Error(`appLink: "${path}" must start with /`);
  return appUrl(env) + path;
}

/** The app's origin, or "" when APP_URL is not usable: for CORS defaults, where a missing value blocks the call. */
export function appOriginOrEmpty(env?: Env): string {
  try {
    return appUrl(env);
  } catch (e) {
    // Unset is the plain case. Set but unusable is a mistake worth a line in the log.
    if (((env ?? runtimeEnv())?.get("APP_URL") ?? "").trim()) console.error((e as Error).message);
    return "";
  }
}

/**
 * The app's origin, or the error response to return. Call it before the function writes or sends anything, so a
 * missing APP_URL stops the request whole instead of half-done:
 *   const app = appUrlOrResponse(corsHeaders); if (app instanceof Response) return app;
 */
export function appUrlOrResponse(headers: Record<string, string> = {}, env?: Env): string | Response {
  try {
    return appUrl(env);
  } catch (e) {
    if (e instanceof AppUrlError) return appUrlErrorResponse(e, headers);
    throw e;
  }
}

/**
 * The JSON error response for a function that could not build an app link (500: a configuration fault). The detail
 * (which secret, and its value) goes to the log only: some of these functions answer anonymous callers.
 */
export function appUrlErrorResponse(e: AppUrlError, headers: Record<string, string> = {}): Response {
  console.error(e.message);
  return new Response(JSON.stringify({ error: e.code, message: "The app's address is not configured on the server." }), {
    status: 500,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
