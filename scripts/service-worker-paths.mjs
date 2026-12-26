// Single source of truth for navigation requests that must bypass the PWA's
// index.html fallback. check-bundle.mjs also requires these exact expressions in
// the generated production worker, so a configuration-only change cannot pass
// without being emitted into dist/sw.js.
export const NAVIGATION_FALLBACK_DENYLIST = [
  /^\/~oauth/,
  /^\/(auth|rest|functions|storage)\/v1(?:\/|$)/,
  /^\/v1(?:\/|$)/,
  /^\/health(?:\/|$)/,
  /^\/calendar\//,
];

export function serviceWorkerBypassFindings(swText) {
  return NAVIGATION_FALLBACK_DENYLIST
    .filter((pattern) => !swText.includes(String(pattern)))
    .map((pattern) => String(pattern));
}
