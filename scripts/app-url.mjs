// The app's own address, which vite.config.ts builds into the browser bundle as VITE_APP_URL (board task CFG1).
// Auth email links (sign-up confirmation, password reset: src/lib/auth-config.ts) and calendar feed links
// (src/lib/calendar-feed.ts) are built from it. So it must be the app's domain: app.protectorcare.com.au or
// app.prtcas.com.au, whichever the owner makes canonical. It must never be the marketing site at prtcas.com.au, a
// separate project. Links sent there do not work, and the tokens in them end up in that project's logs.
//
// A build (any mode but development) takes it from VITE_APP_URL, else from VERCEL_PROJECT_PRODUCTION_URL. That is
// the shortest production domain Vercel gives the project, so set VITE_APP_URL on Vercel to choose the canonical
// one. There is no built-in fallback. Such a build fails when it has neither, or when the address is not a plain
// https origin. The dev server and development builds use VITE_APP_URL alone, unchecked, and leave it unset when it
// is not given. The app then uses the page's own origin. The marketing site is refused in every mode.

/** The marketing site's hosts: never the app's address. */
export const MARKETING_HOSTS = ["prtcas.com.au", "www.prtcas.com.au"];

const HOW_TO_SET =
  "Set VITE_APP_URL to the app's own address, https://app.protectorcare.com.au or https://app.prtcas.com.au " +
  "(on Vercel, VERCEL_PROJECT_PRODUCTION_URL is used when VITE_APP_URL is unset).";

// `source` names the variable the value came from, so the message points at the setting to change.
const fail = (problem, source = "VITE_APP_URL") => {
  throw new Error(`App address (${source}): ${problem} ${HOW_TO_SET}`);
};

const isMarketingSite = (value) => {
  let host;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname;
  } catch {
    return false;
  }
  return MARKETING_HOSTS.includes(host.replace(/\.+$/, ""));
};

/** True for the builds whose app address is required and checked: every `vite build` but a development one. */
export const checkedBuild = ({ mode, command }) => command === "build" && mode !== "development";

/**
 * The app URL a build should use, as an origin without a trailing slash, or undefined when none is set outside a
 * checked build. `vars` holds VITE_APP_URL and VERCEL_PROJECT_PRODUCTION_URL; `mode` and `command` are Vite's.
 * Throws for a checked build with no usable address, and for the marketing site in any mode.
 */
export function resolveAppUrl(vars, { mode, command }) {
  const checked = checkedBuild({ mode, command });
  const explicit = (vars.VITE_APP_URL ?? "").trim();
  // Vercel gives a bare host; a value that already has a scheme is taken as it is (and checked below).
  const vercel = checked ? (vars.VERCEL_PROJECT_PRODUCTION_URL ?? "").trim() : "";
  const value = explicit || (vercel && (/^[a-z][a-z0-9+.-]*:\/\//i.test(vercel) ? vercel : `https://${vercel}`));
  const source = explicit ? "VITE_APP_URL" : "VERCEL_PROJECT_PRODUCTION_URL";

  if (value && isMarketingSite(value)) {
    fail(`"${value}" is the marketing site, not the app: auth and calendar links sent there do not work and leak their tokens into that site's logs.`, source);
  }
  if (!value) {
    if (checked) fail("a build needs the app's address, and neither VITE_APP_URL nor VERCEL_PROJECT_PRODUCTION_URL is set.", "none set");
    return undefined;
  }
  if (!checked) return value.replace(/\/+$/, "");

  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`"${value}" is not a URL (it needs https:// in front).`, source);
  }
  if (url.protocol !== "https:") fail(`"${value}" must start with https://.`, source);
  // A trailing dot names the same host but would not match the auth service's allowed redirect addresses.
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || url.hostname.endsWith(".")) {
    fail(`"${value}" must be the app's origin alone, with no path, query, sign-in details or trailing dot.`, source);
  }
  return url.origin;
}
