/**
 * Boot-time environment validator.
 *
 * Philosophy: only crash for things the app *cannot* run without.
 * - Supabase URL + key → hard fail (no backend = no app).
 * - VITE_APP_URL → optional. When unset we fall back to window.location.origin
 *   so deployments on Vercel previews / custom hosts / Lovable just work.
 *   Set it explicitly on your canonical production domain so password reset
 *   and OAuth callback emails always point to the right place.
 */

const isProd = import.meta.env.PROD;

function warn(msg: string) {
   
  console.warn(`[env] ${msg}`);
}

function fail(msg: string): never {
  throw new Error(`[env] ${msg}`);
}

const appUrl = import.meta.env.VITE_APP_URL as string | undefined;

if (!appUrl || !appUrl.trim()) {
  if (isProd) {
    warn(
      "VITE_APP_URL is not set. Auth redirect links (password reset, OAuth, " +
        "invites) will fall back to the current browser origin. Set VITE_APP_URL " +
        "to your canonical https:// domain for production email links."
    );
  } else {
    warn("VITE_APP_URL not set — using window.location.origin (dev only).");
  }
} else if (!appUrl.startsWith("https://") && isProd) {
  warn(`VITE_APP_URL should be an https:// URL in production (got: ${appUrl}).`);
}

// Supabase vars are genuinely required — fail loudly if missing.
if (!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) {
  fail("Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY.");
}

export const ENV = {
  appUrl: appUrl || (typeof window !== "undefined" ? window.location.origin : ""),
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL as string,
  isProd,
};
