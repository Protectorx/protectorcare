/**
 * Auth configuration helpers.
 * Centralises redirect URL logic so production deployments
 * always use the correct domain instead of window.location.origin
 * (which could be a preview/staging URL in some environments).
 */

/** 
 * Returns the canonical app URL for auth redirects.
 * Priority: VITE_APP_URL env var → window.location.origin (dev fallback)
 */
export function getAppUrl(): string {
  const envUrl = import.meta.env.VITE_APP_URL as string | undefined;
  if (envUrl && envUrl.startsWith("https://")) return envUrl.replace(/\/$/, "");
  return window.location.origin;
}

/** Redirect URL for email verification after signup */
export function getSignupRedirectUrl(): string {
  return `${getAppUrl()}/dashboard`;
}

/** Redirect URL for password reset emails */
export function getPasswordResetUrl(): string {
  return `${getAppUrl()}/reset-password`;
}

/** Redirect URL for Google OAuth */
export function getOAuthRedirectUrl(): string {
  return `${getAppUrl()}/dashboard`;
}
